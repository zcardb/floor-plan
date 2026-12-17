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

// 与 interior-ai-design 的协议、鉴权和路由保持一致，不允许调用者提供上游地址。
type Protocol = "chat" | "anthropic" | "responses" | "gemini";
const protocols = new Map<string, Protocol>([
  ["alibaba/qwen-3.8-max", "chat"], ["moonshotai/kimi-k3", "chat"], ["minimax/minimax-m3", "chat"],
  ["anthropic/claude-opus-5.5", "anthropic"], ["anthropic/claude-sonnet-5.5", "anthropic"],
  ["openai/gpt-6.1-sol", "responses"], ["openai/gpt-6-astra", "responses"], ["openai/gpt-6-luna", "responses"],
  ["google/gemini-3.8-flash", "gemini"],
]);
type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
type ModelInput = {
  model: string; stream: true; max_tokens: number;
  messages: { role: string; content: string | Part[] }[];
  tools?: { type: "function"; function: { name: string; description?: string; parameters: object } }[];
};

function modelInput(raw: string): ModelInput | null {
  const { model, stream, max_tokens, messages, tools } = JSON.parse(raw) ?? {};
  if (!protocols.has(model) || stream !== true ||
      !Number.isInteger(max_tokens) || max_tokens < 1 || max_tokens > 4096 ||
      !Array.isArray(messages) || !messages.length || messages.length > 32) return null;
  const clean: ModelInput["messages"] = [];
  for (const message of messages) {
    const { role, content } = message ?? {};
    if (!["system", "assistant", "user"].includes(role)) return null;
    if (typeof content === "string") {
      clean.push({ role, content });
      continue;
    }
    if (role !== "user" || !Array.isArray(content) || !content.length || content.length > 7) return null;
    const parts: Part[] = [];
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

function upstreamBody(protocol: Protocol, input: ModelInput) {
  if (protocol === "chat") return input;
  const { model, messages, max_tokens } = input;
  const fn = input.tools?.[0]?.function;
  if (protocol === "responses") return {
    model, stream: true, store: false, max_output_tokens: max_tokens,
    tools: fn && [{ type: "function", ...fn, strict: false }],
    input: messages.map(({ role, content }) => ({
      role, content: typeof content === "string" ? content : content.map(part => part.type === "text"
        ? { type: "input_text", text: part.text }
        : { type: "input_image", image_url: part.image_url.url }),
    })),
  };
  const system = messages.filter(m => m.role === "system").map(m => m.content).join("\n");
  const turns = messages.filter(m => m.role !== "system");
  const base64 = (url: string) => url.slice(url.indexOf(",") + 1);
  if (protocol === "anthropic") return {
    model, stream: true, system, max_tokens,
    tools: fn && [{ name: fn.name, description: fn.description, input_schema: fn.parameters }],
    messages: turns.map(({ role, content }) => ({
      role, content: typeof content === "string" ? content : content.map(part => part.type === "text" ? part : {
        type: "image", source: { type: "base64", media_type: "image/jpeg", data: base64(part.image_url.url) },
      }),
    })),
  };
  return {
    systemInstruction: { parts: [{ text: system }] },
    generationConfig: { maxOutputTokens: max_tokens },
    tools: fn && [{ functionDeclarations: [fn] }],
    contents: turns.map(({ role, content }) => ({
      role: role === "assistant" ? "model" : "user",
      parts: typeof content === "string" ? [{ text: content }] : content.map(part => part.type === "text"
        ? { text: part.text }
        : { inlineData: { mimeType: "image/jpeg", data: base64(part.image_url.url) } }),
    })),
  };
}

// 即使上游返回 200，仍可能在 SSE 中包含错误详情、诊断或思考过程。
function modelStream(body: ReadableStream<Uint8Array>, protocol: Protocol, jsonResponse: boolean) {
  const failure = 'data: {"error":true}\n\n';
  const done = "data: [DONE]\n\n";
  let tail = "";
  let hasText = false, hasTool = false;
  function convert(data: string) {
    const value = JSON.parse(data);
    let output = "";
    let complete = jsonResponse;
    const send = (delta: object) => { output += `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`; };
    const text = (content: unknown) => {
      if (typeof content === "string" && content) {
        hasText = true;
        send({ content });
      }
    };
    const tool = (name: unknown, args: unknown) => {
      if (name && (name !== "propose_edits" || hasTool)) throw new Error("unexpected tool");
      if (name) hasTool = true;
      if (!hasTool || (args != null && typeof args !== "string")) throw new Error("invalid arguments");
      send({ tool_calls: [{ index: 0, function: { name, arguments: args } }] });
    };
    for (const chunk of Array.isArray(value) ? value : [value]) {
      if (chunk.error || chunk.type === "error") return failure;
      if (protocol === "chat") {
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason && !["tool_calls", "stop"].includes(choice.finish_reason)) return failure;
        const delta = choice.delta ?? choice.message ?? {};
        if (Array.isArray(delta.content)) {
          for (const part of delta.content) if (part.type === "text") text(part.text);
        } else text(delta.content);
        for (const call of delta.tool_calls ?? []) {
          if (call.index || !call.function) return failure;
          tool(call.function.name, call.function.arguments);
        }
        if (choice.finish_reason) complete = true;
      } else if (protocol === "anthropic") {
        const reason = chunk.delta?.stop_reason ?? chunk.stop_reason;
        if (reason && !["end_turn", "stop_sequence", "tool_use"].includes(reason)) return failure;
        const blocks = chunk.type === "content_block_start" ? [chunk.content_block] : chunk.content ?? [];
        for (const block of blocks) {
          if (block.type === "text") text(block.text);
          if (block.type === "tool_use") tool(block.name, block.input && Object.keys(block.input).length
            ? JSON.stringify(block.input) : "");
        }
        if (chunk.type === "content_block_delta") {
          if (chunk.delta.type === "text_delta") text(chunk.delta.text);
          if (chunk.delta.type === "input_json_delta") tool(undefined, chunk.delta.partial_json);
        }
        if (chunk.type === "message_stop") complete = true;
      } else if (protocol === "responses") {
        if (["response.failed", "response.incomplete", "response.cancelled"].includes(chunk.type)) return failure;
        if (chunk.type === "response.output_text.delta") text(chunk.delta);
        if (chunk.type === "response.output_item.added" && chunk.item.type === "function_call") {
          tool(chunk.item.name, chunk.item.arguments);
        }
        if (chunk.type === "response.function_call_arguments.delta") tool(undefined, chunk.delta);
        // completed 通常还包含全部已流出的正文与工具，不得重复追加。
        if (chunk.type === "response.completed" || jsonResponse) {
          const result = chunk.response ?? chunk;
          if (result.error || (result.status && result.status !== "completed")) return failure;
          const includeTools = !hasTool;
          if (!hasText) text(result.output_text);
          const includeText = !hasText;
          for (const item of result.output ?? []) {
            if (includeText && item.type === "message") {
              for (const part of item.content ?? []) if (part.type === "output_text") text(part.text);
            }
            if (includeTools && item.type === "function_call") tool(item.name, item.arguments);
          }
          complete = true;
        }
      } else {
        const candidate = chunk.candidates?.[0];
        if (chunk.promptFeedback?.blockReason || (candidate?.finishReason && candidate.finishReason !== "STOP")) {
          return failure;
        }
        for (const part of candidate?.content?.parts ?? []) {
          if (part.thought) continue;
          text(part.text);
          if (part.functionCall) tool(part.functionCall.name, JSON.stringify(part.functionCall.args));
        }
        if (candidate?.finishReason === "STOP") complete = true;
      }
    }
    return output + (complete ? done : "");
  }
  function filter(line: string) {
    if (!jsonResponse && !line.startsWith("data:")) return "";
    const data = (jsonResponse ? line : line.slice(5)).trim();
    if (data === "[DONE]") return done;
    try {
      return convert(data);
    } catch {
      return failure;
    }
  }
  return body.pipeThrough(new TextDecoderStream()).pipeThrough(new TransformStream<string, string>({
    transform(chunk, controller) {
      const lines = jsonResponse ? [tail + chunk] : (tail + chunk).split("\n");
      tail = lines.pop()!;
      if (tail.length > 2_000_000) {
        controller.enqueue(failure);
        return controller.terminate();
      }
      for (const line of lines) {
        const event = filter(line);
        if (event) controller.enqueue(event);
        if (event === failure || event.endsWith(done)) return controller.terminate();
      }
    },
    flush(controller) {
      if (tail) controller.enqueue(filter(tail));
    },
  })).pipeThrough(new TextEncoderStream());
}

async function imageTask(input: { prompt?: unknown; taskId?: unknown }, sessionId: string) {
  const token = Deno.env.get("AI_API_TOKEN_eba6e37b0b3d");
  if (!token) return unavailable();
  const base = "https://api.enter.pro/code/api/v1/ai";
  const auth = { Authorization: `Bearer ${token}`, "X-Session-ID": sessionId, "X-Enter-Project-ID": "eba6e37b0b3d4d608b63a3efedec61a3" };
  const { prompt, taskId } = input;
  if (taskId !== undefined) {
    if (typeof taskId !== "string" || !taskId || taskId.length > 250) return json(400, {});
    const result = await fetch(base + "/tasks/" + encodeURIComponent(taskId), {
      redirect: "manual", headers: auth, signal: AbortSignal.timeout(15000),
    });
    if (!result.ok) return unavailable();
    const task = await result.json();
    if (task.status === "failed") return unavailable();
    if (task.status !== "succeed") return json(200, { pending: true });
    const url = task.images?.[0]?.url;
    return typeof url === "string" && new URL(url).protocol === "https:" ? json(200, { url }) : unavailable();
  }
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 2000) return json(400, {});
  const result = await fetch(base + "/images", {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(30000),
    headers: { ...auth, "Content-Type": "application/json", "X-Async": "true" },
    body: JSON.stringify({
      model: "doubao/seedream-5", type: "txt_2_img", prompt,
      image_option: { ratio: "4:3", resolution: "2k", format: "webp" },
    }),
  });
  if (!result.ok) return unavailable();
  const task = await result.json();
  return typeof task.task_id === "string" ? json(200, { taskId: task.task_id }) : unavailable();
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

  const data = JSON.parse(raw);
  if (data?.model === "doubao/seedream-5") return imageTask(data, sessionId);
  const input = modelInput(raw);
  if (!input) return json(400, { message: "模型请求无效" });
  const token = Deno.env.get("AI_API_TOKEN_eba6e37b0b3d");
  if (!token) return unavailable();
  const protocol = protocols.get(input.model)!;
  const endpoint = protocol === "gemini"
    ? `https://api.enter.pro/code/api/ai/v1beta/models/${input.model}:streamGenerateContent`
    : "https://api.enter.pro/code/api/v1/ai/" + { chat: "chat/completions", responses: "responses", anthropic: "messages" }[protocol];
  const result = await fetch(endpoint, {
    method: "POST", redirect: "manual", signal: AbortSignal.any([req.signal, AbortSignal.timeout(90_000)]),
    headers: {
      ...(protocol === "gemini" ? { "x-goog-api-key": token } : { Authorization: `Bearer ${token}` }),
      "Content-Type": "application/json",
      "X-Session-ID": sessionId, "X-Enter-Project-ID": "eba6e37b0b3d4d608b63a3efedec61a3",
    },
    body: JSON.stringify(upstreamBody(protocol, input)),
  });
  const type = result.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (!result.ok || !result.body || (type !== "text/event-stream" && type !== "application/json")) {
    await result.body?.cancel();
    return json(502, { message: "模型服务暂不可用" });
  }
  return new Response(modelStream(result.body, protocol, type === "application/json"), {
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
