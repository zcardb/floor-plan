import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization,x-client-info,apikey,content-type",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
  "Cache-Control": "no-store",
};
const json = (status: number, body: unknown) => Response.json(body, { status, headers });
const unauthorized = () => json(401, { message: "请登录后使用对话" });
const unavailable = () => json(503, { message: "暂时无法连接对话服务" });
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

function workerOrigin() {
  const url = new URL(Deno.env.get("CLOVER_WORKER_URL") ?? "");
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
  if (url.protocol === "https:" || url.protocol === "wss:") return `wss://${url.host}`;
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.protocol === "http:") {
    return `ws://${url.host}`;
  }
  return null;
}

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const encoder = new TextEncoder();
const hmacKey = (secret: string, usage: "sign" | "verify") => crypto.subtle.importKey(
  "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage],
);

async function issueTicket(secret: string, sub: string, projectId: string, sessionId: string) {
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + 60;
  const claims = { v: 1, sub, projectId, sessionId, jti: crypto.randomUUID(), iat, exp };
  const payload = base64url(encoder.encode(JSON.stringify(claims)));
  // 与 Worker 约定：密钥使用 64 位十六进制文本本身，签名覆盖已编码的第一段。
  const key = await hmacKey(secret, "sign");
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return {
    ticket: `${payload}.${base64url(new Uint8Array(signature))}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

function modelInput(raw: string) {
  const { model, stream, max_tokens, messages, tools } = JSON.parse(raw) ?? {};
  if (model !== "alibaba/qwen-3.8-max" || stream !== true ||
      !Number.isInteger(max_tokens) || max_tokens < 1 || max_tokens > 4096 ||
      !Array.isArray(messages) || !messages.length || messages.length > 32) return null;
  const clean = [];
  for (const message of messages) {
    const { role, content } = message ?? {};
    if (!["system", "assistant", "user"].includes(role)) return null;
    if (typeof content === "string") {
      clean.push({ role, content });
      continue;
    }
    if (role !== "user" || !Array.isArray(content) || !content.length || content.length > 7) return null;
    const parts = [];
    for (const part of content) {
      const url = part?.image_url?.url;
      if (part?.type === "text" && typeof part.text === "string") parts.push({ type: "text", text: part.text });
      else if (part?.type === "image_url" && typeof url === "string" &&
               /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(url)) {
        parts.push({ type: "image_url", image_url: { url } });
      } else return null;
    }
    clean.push({ role, content: parts });
  }
  const request = { model, stream, max_tokens, messages: clean };
  if (tools === undefined || (Array.isArray(tools) && !tools.length)) return request;
  if (!Array.isArray(tools) || tools.length !== 1 || tools[0]?.type !== "function") return null;
  const { name, description, parameters } = tools[0].function ?? {};
  if (name !== "propose_edits" || parameters?.type !== "object" ||
      (description !== undefined && typeof description !== "string")) return null;
  return { ...request, tools: [{ type: "function", function: { name, description, parameters } }] };
}

// 即使上游返回 200，仍可能在 SSE 中包含错误详情、诊断或思考过程。
function modelStream(body: ReadableStream<Uint8Array>) {
  const failure = 'data: {"error":true}\n\n';
  let tail = "";
  function filter(line: string) {
    if (!line.startsWith("data:")) return "";
    const data = line.slice(5).trim();
    if (data === "[DONE]") return "data: [DONE]\n\n";
    try {
      const chunk = JSON.parse(data);
      if (chunk?.error || chunk?.type === "error") return failure;
      const choice = chunk?.choices?.[0];
      if (!choice) return "";
      const delta = choice.delta ?? choice.message ?? {};
      const { content, tool_calls } = delta;
      const clean = { delta: { content, tool_calls }, finish_reason: choice.finish_reason };
      return `data: ${JSON.stringify({ choices: [clean] })}\n\n`;
    } catch {
      return failure;
    }
  }
  return body.pipeThrough(new TextDecoderStream()).pipeThrough(new TransformStream<string, string>({
    transform(chunk, controller) {
      const lines = (tail + chunk).split("\n");
      tail = lines.pop()!;
      if (tail.length > 2_000_000) {
        controller.enqueue(failure);
        return controller.terminate();
      }
      for (const line of lines) {
        const event = filter(line);
        if (event) controller.enqueue(event);
      }
    },
    flush(controller) {
      if (tail) controller.enqueue(filter(tail));
    },
  })).pipeThrough(new TextEncoderStream());
}

async function relayModel(req: Request) {
  const timestamp = req.headers.get("X-Clover-Timestamp") ?? "";
  const sessionId = req.headers.get("X-Session-Id") ?? "";
  const signature = req.headers.get("X-Clover-Signature") ?? "";
  const secret = Deno.env.get("CLOVER_TICKET_SECRET");
  const denied = () => json(401, { message: "请求签名无效" });
  const fresh = () => Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) <= 30;
  if (!secret || !/^[0-9a-f]{64}$/i.test(secret) || !uuid.test(sessionId) ||
      !/^\d{10}$/.test(timestamp) || !fresh() || !/^[0-9a-f]{64}$/.test(signature)) return denied();

  const limit = 2_000_000;
  const tooLarge = () => json(413, { message: "请求内容过长" });
  if (Number(req.headers.get("content-length")) > limit) return tooLarge();
  if (!req.body) return denied();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let size = 0;
  let raw = "";
  for await (const chunk of req.body) {
    size += chunk.length;
    if (size > limit) return tooLarge();
    raw += decoder.decode(chunk, { stream: true });
  }
  raw += decoder.decode();
  // 公开的 anon key 只能通过网关。模型调用必须以独立域前缀验签，不能复用浏览器票据。
  const payload = encoder.encode(`model.v1\n${timestamp}\n${sessionId}\n${raw}`);
  const mac = Uint8Array.from(signature.match(/../g)!, pair => parseInt(pair, 16));
  const key = await hmacKey(secret, "verify");
  if (!await crypto.subtle.verify("HMAC", key, mac, payload) || !fresh()) return denied();

  const input = modelInput(raw);
  if (!input) return json(400, { message: "模型请求无效" });
  const token = Deno.env.get("AI_API_TOKEN_eba6e37b0b3d");
  if (!token) return unavailable();
  const result = await fetch("https://api.enter.pro/code/api/v1/ai/chat/completions", {
    method: "POST", redirect: "manual", signal: AbortSignal.any([req.signal, AbortSignal.timeout(90_000)]),
    headers: {
      Authorization: `Bearer ${token}`, "Content-Type": "application/json",
      "X-Session-ID": sessionId, "X-Enter-Project-ID": "eba6e37b0b3d4d608b63a3efedec61a3",
    },
    body: JSON.stringify(input),
  });
  if (!result.ok || !result.body || !result.headers.get("Content-Type")?.includes("text/event-stream")) {
    await result.body?.cancel();
    return json(502, { message: "模型服务暂不可用" });
  }
  return new Response(modelStream(result.body), {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return json(405, { message: "请求方式不支持" });
  if (/^(?:\/(?:functions\/v1\/)?clover-agent-session)?\/model\/?$/.test(new URL(req.url).pathname)) {
    return relayModel(req).catch(() => json(502, { message: "模型服务暂不可用" }));
  }
  const authorization = req.headers.get("Authorization") ?? "";
  const token = /^Bearer (\S+)$/i.exec(authorization)?.[1];
  if (!token) return unauthorized();
  if (Number(req.headers.get("content-length")) > 1024) return json(413, { message: "请求内容过长" });
  const body = await req.json().catch(() => null);
  const projectId = body?.projectId;
  if (typeof projectId !== "string" || !uuid.test(projectId)) return json(400, { message: "项目编号无效" });
  const { action = "connect", sessionId, page = 1, pageSize = 20 } = body;
  const args: Record<string, unknown> = { p_project_id: projectId, p_action: action };
  if (sessionId !== undefined || action === "rename") {
    if ((action !== "connect" && action !== "rename") || typeof sessionId !== "string" || !uuid.test(sessionId)) {
      return json(400, { message: "会话编号无效" });
    }
    args.p_session_id = sessionId;
  }
  if (action === "list") {
    if (!Number.isInteger(page) || page < 1 || page > 2147483647 || !Number.isInteger(pageSize) || pageSize < 0) {
      return json(400, { message: "分页参数无效" });
    }
    const { query = "" } = body;
    if (typeof query !== "string" || Array.from(query.trim()).length > 60) {
      return json(400, { message: "搜索内容最多 60 个字符" });
    }
    args.p_query = query.trim();
    args.p_page = page;
    args.p_page_size = Math.min(pageSize, 100);
  } else if (action === "create" || action === "rename") {
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title || Array.from(title).length > 60 || /\p{Cc}/u.test(title)) {
      return json(400, { message: "请输入 1 至 60 个字符的会话名称" });
    }
    args.p_title = title;
  } else if (action !== "connect") {
    return json(400, { message: "不支持该操作" });
  }

  try {
    const client = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authorization } },
    });
    const { data: { user }, error: authError } = await client.auth.getUser(token);
    if (authError && (!authError.status || authError.status >= 500 || authError.status === 429)) return unavailable();
    if (authError || !user || !uuid.test(user.id) || user.is_anonymous) return unauthorized();

    // 使用调用者身份而非 service_role：项目和会话两层 RLS 同时生效。
    const { data, error, status } = await client.rpc("interior_clover_session", args);
    if (status === 401) return unauthorized();
    if (error) return unavailable();
    if (data === null || (sessionId !== undefined && sessionId !== data.id)) {
      return json(403, { message: "项目或会话不存在，或无权访问" });
    }
    if (action === "list") return json(200, data);
    const { id, title } = data;
    if (typeof id !== "string" || !uuid.test(id) || typeof title !== "string") return unavailable();
    if (action !== "connect") return json(200, { id, title });

    const origin = workerOrigin();
    const secret = Deno.env.get("CLOVER_TICKET_SECRET");
    if (!origin || !secret || !/^[0-9a-f]{64}$/i.test(secret)) return unavailable();
    const ticket = await issueTicket(secret, user.id, projectId, id);
    return json(200, { url: `${origin}/ws/${id}`, sessionId: id, title, ...ticket });
  } catch {
    return unavailable();
  }
});
