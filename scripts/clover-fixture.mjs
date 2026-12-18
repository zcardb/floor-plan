// node scripts/clover-fixture.mjs (Node >= 22.19); local only, no Enter or Cloudflare credentials.
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const user = { id: "11111111-1111-4111-8111-111111111111", email: "clover@example.test", role: "authenticated" };
const projectId = "22222222-2222-4222-8222-222222222222";
const sessionId = "33333333-3333-4333-8333-333333333333";
const sessions = [{ id: sessionId, title: "设计对话" }];
const projectSessions = new Map([[projectId, sessions]]);
const api = "http://127.0.0.1:8791";
const modelToken = randomBytes(16).toString("hex");
const config = {
  SUPABASE_URL: api,
  SUPABASE_ANON_KEY: "fixture",
  CLOVER_WORKER_URL: "http://127.0.0.1:8787",
  CLOVER_TICKET_SECRET: randomBytes(32).toString("hex"),
};

// Run the unmodified Edge Function with the project's installed client and local HTTP stubs.
let exchange;
globalThis.Deno = {
  env: { get: key => config[key] },
  serve: handler => { exchange = handler; },
};
registerHooks({
  resolve(specifier, context, next) {
    return next(specifier === "https://esm.sh/@supabase/supabase-js@2" ? "@supabase/supabase-js" : specifier, context);
  },
});
await import("../supabase/functions/clover-agent-session/index.ts");

function sessionRpc({ p_project_id, p_action, p_session_id, p_title, p_page, p_page_size, p_query = "" }) {
  if (!projectSessions.has(p_project_id)) projectSessions.set(p_project_id, [{ id: randomUUID(), title: "设计对话" }]);
  const sessions = projectSessions.get(p_project_id);
  if (p_action === "list") {
    const start = (p_page - 1) * p_page_size;
    const filtered = sessions.filter(item => item.title.toLowerCase().includes(p_query.toLowerCase()));
    return {
      list: filtered.slice(start, start + p_page_size),
      pagination: { page: p_page, pageSize: p_page_size, total: filtered.length },
      counts: { all: sessions.length },
    };
  }
  if (p_action === "create") {
    const created = { id: randomUUID(), title: p_title };
    sessions.unshift(created);
    return created;
  }
  const session = sessions.find(item => item.id === (p_session_id ?? sessions.at(-1).id));
  if (!session) return null;
  if (p_action === "rename") session.title = p_title;
  return session;
}

async function model(req, res, body) {
  if (req.headers.authorization !== `Bearer ${modelToken}`) return res.writeHead(401).end();
  const { messages } = JSON.parse(body);
  const { content } = messages.at(-1);
  const input = JSON.parse(typeof content === "string" ? content : content[0].text);
  const prompt = [input.text, ...input.comments.map(c => c.text)].join("\n");
  if (prompt.includes("报错")) return res.writeHead(500).end();
  if (prompt.includes("慢速")) await delay(5000);
  if (res.destroyed) return;
  const room = input.snapshot?.rooms?.[0];
  const rename = prompt.includes("改名") && room?.id;
  const fridge = input.snapshot?.furniture?.find(f => f.type === "fridge");
  const kitchen = input.snapshot?.rooms?.find(r => r.name === "厨房");
  const move = prompt.includes("冰箱") && fridge && kitchen;
  const reply = move
    ? "已生成冰箱移入厨房的候选方案，等待画布校验。"
    : rename
    ? "建议把这个房间改为**阅读室**。确认后，新的名称会显示在平面图上。"
    : [
        "建议把**阅读区**安排在窗边，保留从门口到窗前的通道。",
        "### 布局建议",
        "1. 书桌侧对窗户，减少屏幕反光。\n2. 靠墙放一排浅书柜，座椅后方留出约 90 厘米。",
        "再补一盏可调角度的落地灯，晚上阅读也会更舒适。",
      ].join("\n\n");
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
  const send = delta => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  if (messages[0]?.content.includes("CLOVER_PLAN_V1")) {
    const code = input.catalog.find(item => item.type === "sofa").code;
    const result = {
      summary: "南向开间", width: 6000, depth: 5000, walls: [],
      rooms: [{ id: "r1", name: "客厅", mat: "wood", box: [0, 0, 6000, 5000] }],
      openings: [{ wall: "left", kind: "door", at: 1200, width: 900, into: "right" },
        { wall: "bottom", kind: "window", at: 3000, width: 1600 }],
      furniture: [{ room: "r1", items: [{ code, back: "up", along: 3000, gap: 0 }] }],
    };
    for (const content of ["起居区", "靠近南窗。", "入口向客厅留出通道。", "\n<pl", "an>\n", JSON.stringify(result), "\n</plan>"]) {
      if (res.destroyed) return;
      send({ content });
      await delay(350);
    }
    return res.end("data: [DONE]\n\n");
  }
  for (const chunk of reply.match(/.{1,5}/gsu)) {
    if (res.destroyed) return;
    send({ content: chunk });
    await delay(65);
  }
  if (move || rename) {
    const compact = prompt.includes("小冰箱");
    const edits = move
      ? [{ kind: "furniture", id: fridge.id, roomId: kitchen.id, w: compact ? 400 : 600,
          d: compact ? 450 : 600, height: compact ? 1250 : 1750 }]
      : [{ kind: "room", id: room.id, name: "阅读室" }];
    send({ tool_calls: [{ index: 0, function: { name: "propose_edits", arguments: JSON.stringify({ edits }) } }] });
  }
  res.end("data: [DONE]\n\n");
}

async function route(req, res) {
  const url = new URL(req.url, api);
  const origin = req.headers.origin;
  if (origin && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname)) return res.writeHead(403).end();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 10_000_000) return res.writeHead(413).end();
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks).toString();
  if (url.pathname === "/chat/completions") return model(req, res, body);
  if (url.pathname === "/functions/v1/clover-agent-session") {
    const response = await exchange(new Request(url, { method: req.method, headers: req.headers, body: body || undefined }));
    res.writeHead(response.status, Object.fromEntries(response.headers));
    return res.end(await response.text());
  }
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "authorization,x-client-info,apikey,content-type,x-supabase-api-version");
  res.setHeader("Content-Type", "application/json");
  if (req.method === "OPTIONS") return res.writeHead(204).end();
  if (req.headers.authorization !== "Bearer clover-fixture") return res.writeHead(401).end("{}");
  if (url.pathname === "/auth/v1/user") return res.end(JSON.stringify(user));
  if (url.pathname === "/rest/v1/rpc/interior_clover_session") {
    return res.end(JSON.stringify(sessionRpc(JSON.parse(body))));
  }
  res.writeHead(404).end("{}");
}

const server = createServer((req, res) => {
  route(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(400);
    res.end();
  });
});
server.listen(8791, "127.0.0.1", () => {
  // Ignore .dev.vars, developer credentials, persistent DO state and Wrangler log files.
  const tmp = mkdtempSync(join(tmpdir(), "clover-fixture-"));
  const child = spawn("./node_modules/.bin/wrangler", [
    "dev", "--local", "--ip", "127.0.0.1", "--port", "8787", "--persist-to", join(tmp, "state"),
    "--env-file", "/dev/null", "--var", `ENTER_AI_URL:${api}/chat/completions`, "--log-level", "error",
  ], {
    cwd: new URL("../worker/", import.meta.url),
    stdio: ["ignore", "inherit", "inherit"],
    env: {
      PATH: process.env.PATH, HOME: tmp, CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
      WRANGLER_WRITE_LOGS: "false", WRANGLER_SEND_METRICS: "false",
      ENTER_AI_TOKEN: modelToken, CLOVER_TICKET_SECRET: config.CLOVER_TICKET_SECRET,
    },
  });
  let stopping = false;
  const stop = () => { stopping = true; child.kill("SIGTERM"); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  child.on("error", () => console.error("Cannot start Wrangler. Run npm ci in worker/ first."));
  child.on("close", () => {
    server.close();
    server.closeAllConnections();
    rmSync(tmp, { recursive: true, force: true });
    if (!stopping) process.exitCode = 1;
  });
  console.log(`Local Clover fixture: ${api}; starting Worker at ${config.CLOVER_WORKER_URL}`);
});
