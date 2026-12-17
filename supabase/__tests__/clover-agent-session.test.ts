import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readReply, requestModel, type ModelEnv } from "../../worker/src/model";
import { verifyTicket } from "../../worker/src/ticket";

vi.mock("https://esm.sh/@supabase/supabase-js@2", () => import("@supabase/supabase-js"));

const secret = randomBytes(32).toString("hex");
const userId = randomUUID();
const projectId = randomUUID();
const sessionId = randomUUID();
const session = { id: sessionId, title: "设计对话" };
const config: Record<string, string> = {
  SUPABASE_URL: "https://api.example.test",
  SUPABASE_ANON_KEY: "anon",
  CLOVER_TICKET_SECRET: secret,
  CLOVER_WORKER_URL: "https://worker.example.test/",
};

let handle: (req: Request) => Promise<Response>;
let env: Record<string, string>;
const upstream = vi.fn<typeof fetch>();

beforeAll(async () => {
  vi.stubGlobal("Deno", {
    env: { get: (key: string) => env[key] },
    serve: (handler: typeof handle) => { handle = handler; },
  });
  await import("../functions/clover-agent-session/index");
});

beforeEach(() => {
  env = { ...config };
  upstream.mockReset().mockImplementation(async input => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path === "/auth/v1/user") return Response.json({ id: userId });
    if (path === "/rest/v1/rpc/interior_clover_session") return Response.json(session);
    throw new Error("Unexpected upstream endpoint");
  });
  vi.stubGlobal("fetch", upstream);
});

afterAll(() => vi.unstubAllGlobals());

function post(payload: unknown = { projectId }) {
  return handle(new Request("https://edge.example.test", {
    method: "POST",
    headers: { Authorization: "Bearer test-user", "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }));
}

describe("Worker model relay", () => {
  const url = "https://edge.example.test/functions/v1/clover-agent-session/model";
  const payload = {
    model: "alibaba/qwen-3.8-max", stream: true, max_tokens: 4096,
    messages: [{ role: "user", content: "调整阅读区" }],
    tools: [{ type: "function", function: { name: "propose_edits", parameters: { type: "object" } } }],
  };
  const request = (body = JSON.stringify(payload), offset = 0) => {
    const timestamp = String(Math.floor(Date.now() / 1000) + offset);
    const signature = createHmac("sha256", secret).update(`model.v1\n${timestamp}\n${sessionId}\n${body}`).digest("hex");
    return new Request(url, {
      method: "POST", body, headers: {
        Authorization: "Bearer anon", "Content-Type": "application/json",
        "X-Clover-Timestamp": timestamp, "X-Session-Id": sessionId, "X-Clover-Signature": signature,
      },
    });
  };
  const stream = (body: string) => new Response(body, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "X-Diagnostic": "private" },
  });
  beforeEach(() => { env.AI_API_TOKEN_eba6e37b0b3d = randomBytes(24).toString("hex"); });

  it("rejects missing, incorrect, stale, future or modified signatures without touching Auth or the model", async () => {
    const missing = request();
    missing.headers.delete("X-Clover-Signature");
    const wrong = request();
    wrong.headers.set("X-Clover-Signature", "0".repeat(64));
    const changed = request();
    changed.headers.set("X-Session-ID", randomUUID());
    const mutated = new Request(url, { method: "POST", body: JSON.stringify(payload) + " ", headers: request().headers });
    for (const req of [missing, wrong, request(undefined, -31), request(undefined, 40), changed, mutated]) {
      expect((await handle(req)).status).toBe(401);
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it("rejects unsupported model calls and enforces actual byte count without a Content-Length header", async () => {
    for (const patch of [
      { model: "other" }, { model: "google/gemini-3.8-flash-preview" }, { model: "moonshotai/kimi-k3-extra" },
      { stream: false }, { max_tokens: 0 }, { max_tokens: 4097 }, { max_tokens: 1.1 },
      { messages: [] }, { tools: [{ type: "web_search" }] },
      { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://example.test" } }] }] },
    ]) expect((await handle(request(JSON.stringify({ ...payload, ...patch })))).status).toBe(400);
    expect((await handle(request("大".repeat(700_000)))).status).toBe(413);
    expect(upstream).not.toHaveBeenCalled();
  });

  const chatModels = ["alibaba/qwen-3.8-max", "moonshotai/kimi-k3", "minimax/minimax-m3"];
  it("only submits signed image prompts to the fixed endpoint and returns HTTPS results", async () => {
    const model = "doubao/seedream-5";
    const callImage = (input: object) => handle(request(JSON.stringify({ model, ...input })));
    expect((await callImage({ prompt: " " })).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
    upstream.mockResolvedValueOnce(Response.json({ task_id: "mock-task" }));
    expect(await (await callImage({ prompt: "阅读角" })).json()).toEqual({ taskId: "mock-task" });
    expect(upstream.mock.calls[0][0]).toBe("https://api.enter.pro/code/api/v1/ai/images");
    upstream.mockResolvedValueOnce(Response.json({ status: "processing" }));
    expect(await (await callImage({ taskId: "mock-task" })).json()).toEqual({ pending: true });
    const url = "https://images.example.test/result.webp";
    upstream.mockResolvedValueOnce(Response.json({ status: "succeed", images: [{ url }] }));
    expect(await (await callImage({ taskId: "mock-task" })).json()).toEqual({ url });
    expect(upstream.mock.calls[2][0]).toBe("https://api.enter.pro/code/api/v1/ai/tasks/mock-task");
  });
  const edits = [{ kind: "room", id: "r1", name: "阅读室" }];
  const args = JSON.stringify({ edits });
  const call = { type: "function_call", name: "propose_edits", arguments: args };
  const messages = [{ role: "system", content: "设计助理" }, { role: "user", content: [
    { type: "text", text: "改名" }, { type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/" } },
  ] }];
  const anthropic = ["anthropic/claude-opus-5.5", "anthropic/claude-sonnet-5.5"];
  const responses = ["openai/gpt-6.1-sol", "openai/gpt-6-astra", "openai/gpt-6-luna"];
  const gemini = "google/gemini-3.8-flash";
  const rendered = async (model: string, events: unknown[]) => {
    upstream.mockResolvedValueOnce(stream(events.map(event => "data: " + JSON.stringify(event) + "\n\n").join("")));
    const res = await handle(request(JSON.stringify({ ...payload, model, messages })));
    let reply = "";
    expect(await readReply(res, text => { reply += text; })).toEqual(edits);
    expect(reply).toBe("阅读室");
    const [input, init] = upstream.mock.calls[0];
    const sent = new Request(input, init);
    return { sent, body: await sent.json() };
  };
  it.each(anthropic)("maps Claude Messages for %s, dropping thinking and streaming tool argument fragments", async model => {
    const { sent, body } = await rendered(model, [
      { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "hidden" } },
      { type: "content_block_delta", delta: { type: "text_delta", text: "阅读室" } },
      { type: "content_block_start", content_block: { type: "tool_use", name: call.name, input: {} } },
      { type: "content_block_delta", delta: { type: "input_json_delta", partial_json: args } },
      { type: "message_stop" },
    ]);
    expect(sent.url).toBe("https://api.enter.pro/code/api/v1/ai/messages");
    expect(body.system).toBe("设计助理");
    expect(body.messages[0].content[1].source).toEqual({ type: "base64", media_type: "image/jpeg", data: "/9j/" });
    expect(body.tools[0].input_schema).toEqual(payload.tools[0].function.parameters);
  });
  it.each(responses)("maps Responses API %s without duplicating finalized text or tools", async model => {
    const { sent, body } = await rendered(model, [
      { type: "response.reasoning_summary_text.delta", delta: "hidden" },
      { type: "response.output_text.delta", delta: "阅读室" },
      { type: "response.output_item.added", item: { ...call, arguments: "" } },
      { type: "response.function_call_arguments.delta", delta: args },
      { type: "response.output_item.done", item: call },
      { type: "response.completed", response: { output: [call], output_text: "阅读室" } },
    ]);
    expect(sent.url).toBe("https://api.enter.pro/code/api/v1/ai/responses");
    expect(body.input[1].content[1]).toEqual({ type: "input_image", image_url: "data:image/jpeg;base64,/9j/" });
    expect(body.tools[0].name).toBe(call.name);
    expect(body.store).toBe(false);
  });
  it("maps Gemini inline images, signed header, visible parts and calls", async () => {
    const { sent, body } = await rendered(gemini, [
      { candidates: [{ content: { parts: [{ thought: true, text: "hidden" }, { text: "阅读室" }] } }] },
      { candidates: [{ content: { parts: [{ functionCall: { name: call.name, args: { edits } } }] }, finishReason: "STOP" }] },
    ]);
    expect(sent.url).toContain("v1beta/models/google/gemini-3.8-flash:streamGenerateContent");
    expect(sent.headers.has("Authorization")).toBe(false);
    expect(sent.headers.get("x-goog-api-key")).toBe(env.AI_API_TOKEN_eba6e37b0b3d);
    expect(body.contents[0].parts[1]).toEqual({ inlineData: { mimeType: "image/jpeg", data: "/9j/" } });
    expect(body.tools[0].functionDeclarations[0].name).toBe(call.name);
  });
  it("normalizes ordinary JSON on every route without leaking reasoning fields", async () => {
    for (const [model, data] of [
      [chatModels[0], { choices: [{ message: { content: "ok", reasoning_content: "hidden" } }] }],
      [anthropic[0], { content: [{ type: "thinking", text: "hidden" }, { type: "text", text: "ok" }] }],
      [responses[0], { output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }] }],
      [gemini, [{ candidates: [{ content: { parts: [{ text: "ok" }] } }] }]],
    ]) {
      upstream.mockResolvedValueOnce(Response.json(data));
      const res = await handle(request(JSON.stringify({ ...payload, model })));
      let reply = "";
      expect(await readReply(res, text => { reply += text; })).toBeNull();
      expect(reply).toBe("ok");
    }
  });
  it("rejects blocked or incomplete responses even after a partial reply", async () => {
    for (const [model, event] of [
      [anthropic[0], { type: "message_delta", delta: { stop_reason: "max_tokens" } }],
      [responses[0], { type: "response.incomplete", response: { error: "private" } }],
      [gemini, { candidates: [{ finishReason: "SAFETY" }] }],
    ]) {
      upstream.mockResolvedValueOnce(stream(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`));
      const result = await (await handle(request(JSON.stringify({ ...payload, model })))).text();
      expect(result).toContain("error");
      expect(result).not.toContain("private");
    }
  });
  it.each(chatModels)("only forwards allowlisted fields for %s and streams deltas without diagnostics", async model => {
    const inputBody = { ...payload, model };
    upstream.mockResolvedValueOnce(stream('data: {"choices":[{"delta":{"content":"阅读室"}}]}\n\ndata: [DONE]\n\n'));
    const res = await handle(request(JSON.stringify({ ...inputBody, url: "https://example.test", n: 100 })));
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Diagnostic")).toBeNull();
    expect(res.headers.get("Content-Type")).toContain("text/event-stream");
    const text = await res.text();
    expect(text).toContain("阅读室");
    expect(text).toContain("[DONE]");
    expect(upstream).toHaveBeenCalledTimes(1);
    const [input, init] = upstream.mock.calls[0];
    const sent = new Request(input, init);
    expect(sent.url).toBe("https://api.enter.pro/code/api/v1/ai/chat/completions");
    expect(sent.headers.get("Authorization")).toBe("Bearer " + env.AI_API_TOKEN_eba6e37b0b3d);
    expect(sent.headers.get("X-Session-Id")).toBe(sessionId);
    expect(sent.headers.get("X-Clover-Signature")).toBeNull();
    expect(await sent.json()).toEqual(inputBody);
  });

  it("never returns upstream failure bodies including in-stream errors", async () => {
    upstream.mockResolvedValueOnce(new Response("private upstream error", { status: 502 }));
    const failed = await handle(request());
    expect(failed.status).toBe(502);
    expect(await failed.text()).not.toContain("private");
    upstream.mockResolvedValueOnce(stream('data: {"error":{"message":"private error"}}\n\n'));
    const text = await (await handle(request())).text();
    expect(text).toContain("error");
    expect(text).not.toContain("private");
  });

  it("accepts actual Worker signatures and relays split UTF-8 text and a design proposal back to the Worker", async () => {
    const edits = [{ kind: "room", id: "r1", name: "阅读室" }];
    const frames = [
      { content: "阅读室", reasoning_content: "private" },
      { tool_calls: [{ index: 0, function: { name: "propose_edits", arguments: JSON.stringify({ edits }) } }] },
    ];
    const sse = frames.map(delta => `data: ${JSON.stringify({ choices: [{ delta }] })}\r\n\r\n`).join("") + "data: [DONE]\n\n";
    const bytes = new TextEncoder().encode(sse);
    upstream.mockImplementationOnce((input, init) => handle(new Request(input, init)))
      .mockResolvedValueOnce(new Response(new ReadableStream({
        start(controller) {
          for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
          controller.close();
        },
      }), { headers: { "Content-Type": "text/event-stream" } }));
    let reply = "";
    const result = await requestModel({
      ENTER_AI_MODEL: payload.model, CLOVER_RELAY_URL: url,
      CLOVER_GATEWAY_KEY: "anon", CLOVER_TICKET_SECRET: secret,
    } as ModelEnv, sessionId, [], {
      text: "改名", comments: [], images: ["data:image/jpeg;base64,/9j/"],
    }, { rooms: [{ id: "r1" }] }, new AbortController().signal, delta => { reply += delta; });
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(reply).toBe("阅读室");
    expect(result).toEqual(edits);
  });
});

describe("clover-agent-session", () => {
  it("allows preflight but rejects unauthenticated or invalid requests before accessing Auth", async () => {
    for (const [method, status] of [["OPTIONS", 204], ["GET", 405], ["POST", 401]] as const) {
      const res = await handle(new Request("https://edge.example.test", { method }));
      expect(res.status).toBe(status);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    }
    expect((await post({ projectId: "not-an-id" })).status).toBe(400);
    expect((await post(null)).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("rejects invalid tokens and anonymous Auth users before the session RPC", async () => {
    upstream.mockResolvedValueOnce(Response.json({ message: "expired" }, { status: 401 }));
    expect((await post()).status).toBe(401);
    upstream.mockResolvedValueOnce(Response.json({ id: userId, is_anonymous: true }));
    expect((await post()).status).toBe(401);
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("rejects invalid actions, IDs, titles and pagination before accessing Auth", async () => {
    for (const payload of [
      { action: "remove" }, { sessionId: "not-a-uuid" }, { action: "rename", title: "test" },
      { action: "create", title: "  " }, { action: "create", title: "x".repeat(61) },
      { action: "rename", sessionId, title: "bad\ntitle" }, { action: "list", page: -1 },
      { action: "list", pageSize: 1.2 }, { action: "list", query: "x".repeat(61) }, { action: "list", query: [] },
    ]) expect((await post({ projectId, ...payload })).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("never falls back to a different conversation for a missing or inaccessible session", async () => {
    for (const payload of [
      {}, { sessionId }, { action: "list" }, { action: "create", title: "test" },
      { action: "rename", sessionId, title: "test" },
    ]) {
      upstream.mockResolvedValueOnce(Response.json({ id: userId })).mockResolvedValueOnce(Response.json(null));
      expect((await post({ projectId, ...payload })).status).toBe(403);
    }
    expect((await post({ projectId, sessionId: randomUUID() })).status).toBe(403);
  });

  it("creates, renames and pages the index without issuing a ticket or needing Worker configuration", async () => {
    delete env.CLOVER_TICKET_SECRET;
    const page = { list: [session], pagination: { total: 1, page: 1, pageSize: 20 }, counts: { all: 1 } };
    for (const action of ["list", "create", "rename"]) {
      const result = action === "list" ? page : session;
      upstream.mockResolvedValueOnce(Response.json({ id: userId })).mockResolvedValueOnce(Response.json(result));
      const sessionRef = action === "rename" ? { sessionId } : {};
      const res = await post({ projectId, action, ...sessionRef, title: "  设计对话  ", query: "  设计  " });
      expect(await res.json()).toEqual(result);
      const [input, init] = upstream.mock.calls.at(-1)!;
      const params = await new Request(input, init).json();
      expect(params).toMatchObject({ p_action: action, p_project_id: projectId });
      if (action === "list") expect(params.p_query).toBe("设计");
      if (action !== "list") expect(params.p_title).toBe(session.title);
      if (action === "rename") expect(params.p_session_id).toBe(sessionId);
    }
  });

  it("uses only the requested and verified session to issue a reconnect ticket", async () => {
    const res = await post({ projectId, sessionId });
    const data = await res.json();
    expect(data).toMatchObject({ sessionId, title: session.title });
    const [input, init] = upstream.mock.calls.at(-1)!;
    expect(await new Request(input, init).json()).toMatchObject({ p_project_id: projectId, p_session_id: sessionId });
    expect(await verifyTicket(data.ticket, secret, sessionId, Math.floor(Date.now() / 1000))).toMatchObject({ sessionId });
  });

  it("fails closed on insecure Worker origins, missing secrets or database errors", async () => {
    for (const url of ["http://worker.example.test", "https://user@worker.example.test", "not a URL"]) {
      env.CLOVER_WORKER_URL = url;
      expect((await post()).status).toBe(503);
    }
    env = { ...config, CLOVER_TICKET_SECRET: "short" };
    expect((await post()).status).toBe(503);
    env = { ...config };
    upstream.mockResolvedValueOnce(Response.json({ id: userId }))
      .mockResolvedValueOnce(Response.json({ message: "private database error" }, { status: 500 }));
    const res = await post();
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("private database error");
  });

  it("keeps the caller JWT for Auth and RLS; signs only server-derived user and session IDs", async () => {
    const res = await post({ projectId, sub: randomUUID(), exp: 0 });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(upstream).toHaveBeenCalledTimes(2);
    for (const [input, init] of upstream.mock.calls) {
      const req = new Request(input, init);
      expect(req.headers.get("Authorization")).toBe("Bearer test-user");
      expect(req.headers.get("apikey")).toBe("anon");
      if (req.method === "POST") expect(await req.json()).toEqual({ p_project_id: projectId, p_action: "connect" });
    }
    const { url, ticket, expiresAt } = await res.json();
    expect(url).toBe(`wss://worker.example.test/ws/${sessionId}`);
    const [payload, signature] = ticket.split(".");
    expect(signature).toBe(createHmac("sha256", secret).update(payload).digest("base64url"));
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    expect(claims).toEqual({
      v: 1, sub: userId, projectId, sessionId, jti: expect.stringMatching(/^[\da-f-]{36}$/),
      iat: expect.any(Number), exp: expect.any(Number),
    });
    expect(claims.exp - claims.iat).toBe(60);
    expect(Date.parse(expiresAt)).toBe(claims.exp * 1000);
    expect(await verifyTicket(ticket, secret, sessionId, claims.iat)).toEqual(claims);
    expect(await verifyTicket(ticket, secret, sessionId, claims.exp)).toBeNull();
    const next = await (await post()).json();
    const nextClaims = await verifyTicket(next.ticket, secret, sessionId, claims.iat);
    expect(nextClaims).not.toBeNull();
    expect(nextClaims?.jti).not.toBe(claims.jti);
  });
});
