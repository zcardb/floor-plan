import { afterAll, beforeAll, describe, it } from "vitest";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID as uuid } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

let tmp;
const root = resolve(process.cwd(), "worker");
const secret = randomBytes(32).toString("hex");
const sub = uuid(),
  projectId = uuid();
const sign = (message, format = "hex") => createHmac("sha256", secret).update(message).digest(format);
const all = new Set(),
  calls = [];
let wrangler, target, workerPort, inspectorPort, mockError;

async function wait(read, message, timeout = 6000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (mockError) throw mockError;
    const result = read();
    if (result) return result;
    await sleep(20);
  }
  throw new Error("timeout: " + message);
}
const server = createServer((req, res) => {
  res.on("error", () => {});
  serve(req, res).catch((error) => {
    mockError = error;
    res.writeHead(400).end();
  });
});
async function serve(req, res) {
  assert.equal(req.method, "POST");
  assert.equal(req.url, "/model");
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString("utf8");
  const id = req.headers["x-session-id"];
  const timestamp = req.headers["x-clover-timestamp"];
  if (req.headers["x-clover-signature"] !== sign(["model.v1", timestamp, id, body].join("\n"))) {
    throw new Error("unexpected or missing signature");
  }
  const data = JSON.parse(body);
  const write = (chunk) => {
    if (!res.writableEnded && !res.destroyed)
      res.write("data: " + JSON.stringify({ choices: [{ delta: chunk }] }) + "\n\n");
  };
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" });
  res.flushHeaders();
  calls.push({
    id,
    data,
    text: (content) => write({ content }),
    proposal() {
      write({
        tool_calls: [
          {
            index: 0,
            function: {
              name: "propose_edits",
              arguments: JSON.stringify({ edits: [{ kind: "room", id: "r1", name: "阅读室" }] }),
            },
          },
        ],
      });
    },
    end() {
      if (!res.destroyed && !res.writableEnded) res.end("data: [DONE]\n\n");
    },
  });
}
const count = (id) => calls.filter((x) => x.id === id).length;
const latestPrompt = (request) => {
  const content = request.data.messages.at(-1).content;
  return JSON.parse(Array.isArray(content) ? content[0].text : content);
};
const model = (id, n) => wait(() => calls.filter((x) => x.id === id)[n - 1], "signed model call " + n);
async function port() {
  const s = createServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const n = s.address().port;
  await new Promise((resolve) => s.close(resolve));
  if ([8787, 8791, 9229, workerPort].includes(n)) return port();
  return n;
}
async function start() {
  wrangler = spawn(
    "./node_modules/.bin/wrangler",
    [
      "dev",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(workerPort),
      "--inspector-ip",
      "127.0.0.1",
      "--inspector-port",
      String(inspectorPort),
      "--persist-to",
      join(tmp, "state"),
      "--env-file",
      "/dev/null",
      "--var",
      "CLOVER_RELAY_URL:" + target + "/model",
      "--var",
      "ENTER_AI_URL:" + target + "/model",
      "--log-level",
      "error",
    ],
    {
      cwd: root,
      stdio: ["ignore", "ignore", "inherit"],
      env: {
        PATH: process.env.PATH,
        HOME: tmp,
        CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
        CI: "1",
        WRANGLER_SEND_METRICS: "false",
        WRANGLER_WRITE_LOGS: "false",
        NO_UPDATE_NOTIFIER: "1",
        CLOVER_TICKET_SECRET: secret,
        CLOVER_GATEWAY_KEY: "dummy-local-gateway",
      },
    },
  );
  for (let retry = 0; retry < 160; retry++) {
    if (wrangler.exitCode !== null) throw new Error("Wrangler exited " + wrangler.exitCode);
    try {
      const response = await fetch("http://127.0.0.1:" + workerPort + "/health", {
        redirect: "error",
        signal: AbortSignal.timeout(1200),
      });
      const status = await response.json();
      if (status.service === "clover-agent" && status.configured) return;
    } catch {
      /* Starting. */
    }
    await sleep(100);
  }
  throw new Error("Wrangler not ready");
}
async function stop() {
  for (const ws of all) ws.close(1000);
  if (wrangler && wrangler.exitCode === null && !wrangler.signalCode) {
    const stopped = once(wrangler, "close");
    wrangler.kill("SIGTERM");
    await stopped;
  }
  wrangler = null;
}
async function connect(sessionId, lastSeq = 0) {
  const iat = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({ v: 1, sessionId, projectId, sub, jti: uuid(), iat, exp: iat + 60 }),
  ).toString("base64url");
  const ws = new WebSocket("ws://127.0.0.1:" + workerPort + "/ws/" + sessionId, [
    "clover.v1",
    payload + "." + sign(payload, "base64url"),
  ]);
  all.add(ws);
  const frames = [];
  ws.onclose = () => all.delete(ws);
  ws.onerror = () => {};
  ws.onmessage = ({ data }) => {
    if (data !== "pong") frames.push(JSON.parse(data));
  };
  const send = (event) => ws.send(JSON.stringify({ v: 1, ...event }));
  const event = (type, turnId) =>
    wait(
      () =>
        frames.find(
          (e) =>
            e.type === type && (!turnId || e.turnId === turnId || e.actionId === turnId || e.claimId === turnId),
        ),
      type,
    );
  await wait(() => ws.readyState === WebSocket.OPEN, "open");
  send({ type: "hello", projectId, lastSeq });
  const ready = await event("ready");
  assert.equal(ready.steer, true, "ready.steer required");
  return {
    frames,
    send,
    event,
    close: () => ws.close(1000),
    last: () => Math.max(0, ...frames.map((e) => e.seq ?? 0)),
    has: (type, turnId) => frames.filter((e) => e.type === type && (!turnId || e.turnId === turnId)),
  };
}
const snapshot = { unit: "mm", rooms: [{ id: "r1", name: "客厅" }], furniture: [] };
const chat = (text, extra = {}) => ({
  type: "user_message",
  clientId: uuid(),
  model: "google/gemini-3.8-flash",
  text,
  images: [],
  comments: [],
  designRevision: 17,
  snapshot,
  ...extra,
});
function sequence(ws) {
  const seq = ws.frames.filter((e) => e.seq > 0 && e.type !== "ready").map((e) => e.seq);
  assert.deepEqual(
    seq,
    [...new Set(seq)].sort((a, b) => a - b),
    "duplicate or unordered frames",
  );
}
async function ordered(ws, old, next, actionId) {
  const terminal = actionId
    ? await ws.event("action_result", actionId)
    : await ws.event("turn_cancelled", old.clientId);
  if (actionId) assert.equal(terminal.approved, false);
  else assert.equal(terminal.steered, true);
  const accepted = await ws.event("user_message", next.clientId);
  const started = await ws.event("turn_started", next.clientId);
  assert.ok(terminal.seq < accepted.seq && accepted.seq < started.seq, "old terminal must precede replacement");
  return terminal;
}
async function streamAndReplay() {
  const id = uuid(),
    owner = await connect(id),
    observer = await connect(id);
  const old = chat("OLD-ASK 将主卧改成阅读室"),
    next = chat("NEW-ASK 增加书架", { steer: { turnId: old.clientId } });
  owner.send(old);
  const first = await model(id, 1);
  first.text("OLD-PARTIAL 保留窗边空间。");
  await owner.event("assistant_delta", old.clientId);
  const cut = owner.last();
  owner.send(next);
  owner.send(next);
  await ordered(owner, old, next);
  const terminal = await ordered(observer, old, next);
  const replacement = await model(id, 2);
  const messages = JSON.stringify(replacement.data.messages);
  assert.match(messages, /OLD-ASK/);
  assert.match(messages, /NEW-ASK/);
  assert.equal(latestPrompt(replacement).continuation.unfinished, "OLD-PARTIAL 保留窗边空间。");
  assert.equal(owner.has("user_message", next.clientId)[0].text, next.text);
  assert.equal(owner.has("user_message", next.clientId)[0].steerFrom, old.clientId);
  const stale = chat("STALE", { steer: { turnId: old.clientId } });
  observer.send(stale);
  await observer.event("rejected", stale.clientId);
  observer.send({ type: "cancel", turnId: old.clientId });
  owner.close();
  // A slow transport may still have an old chunk in flight. Try finishing it after the new model started.
  first.text("LATE-OLD");
  first.proposal();
  first.end();
  replacement.text("NEW-ANSWER 书架靠墙。");
  await observer.event("assistant_delta", next.clientId);
  const resumed = await connect(id, cut);
  await ordered(resumed, old, next);
  resumed.send(next);
  await sleep(130);
  replacement.end();
  await observer.event("turn_finished", next.clientId);
  await resumed.event("turn_finished", next.clientId);
  for (const ws of [observer, resumed]) {
    assert.equal(ws.has("turn_cancelled", old.clientId).length, 1);
    assert.equal(ws.has("turn_finished", old.clientId).length, 0);
    assert.equal(ws.has("turn_failed", old.clientId).length, 0);
    assert.equal(ws.has("user_message", next.clientId).length, 1);
    assert.equal(ws.has("turn_started", next.clientId).length, 1);
    assert.equal(ws.has("user_message", stale.clientId).length, 0);
    assert.equal(ws.has("proposal").length, 0);
    assert.ok(!ws.frames.some((e) => e.seq > terminal.seq && e.turnId === old.clientId));
    assert.ok(!JSON.stringify(ws.frames).includes("LATE-OLD"));
    sequence(ws);
  }
  resumed.send(next);
  await sleep(150);
  assert.equal(count(id), 2, "only one request per accepted turn");
  return { id, next, cut };
}
async function claims() {
  const id = uuid(),
    a = await connect(id),
    b = await connect(id);
  async function propose(n) {
    const turn = chat("改名 " + n);
    a.send(turn);
    const task = await model(id, n);
    task.proposal();
    task.end();
    const { actionId } = await a.event("proposal", turn.clientId);
    await b.event("turn_finished", turn.clientId);
    return { turn, actionId };
  }
  const first = await propose(1);
  const claimId = uuid();
  a.send({ type: "claim_action", actionId: first.actionId, claimId });
  assert.equal((await a.event("claim_result", claimId)).granted, true);
  const blocked = chat("不应打断已授权提案", { steer: { turnId: first.turn.clientId, actionId: first.actionId } });
  b.send(blocked);
  await b.event("rejected", blocked.clientId);
  const claim2 = uuid();
  b.send({ type: "claim_action", actionId: first.actionId, claimId: claim2 });
  assert.equal((await b.event("claim_result", claim2)).granted, false);
  b.send({ type: "confirm_action", actionId: first.actionId, approved: false, message: "wrong tab" });
  await sleep(100);
  assert.equal(a.has("action_result").length, 0);
  a.send({ type: "confirm_action", actionId: first.actionId, claimId, approved: true, message: "confirmed" });
  assert.equal((await b.event("action_result", first.actionId)).approved, true);
  const stale = chat("过期提案", { steer: { turnId: first.turn.clientId, actionId: first.actionId } });
  b.send(stale);
  await b.event("rejected", stale.clientId);
  assert.equal(count(id), 1);
  const second = await propose(2);
  const mismatch = chat("错误提案编号", { steer: { turnId: second.turn.clientId, actionId: uuid() } });
  b.send(mismatch);
  await b.event("rejected", mismatch.clientId);
  const steer = chat("改称工作室", {
    steer: { turnId: second.turn.clientId, actionId: second.actionId, feedback: "请保留原有家具" },
  });
  b.send(steer);
  await ordered(a, second.turn, steer, second.actionId);
  await ordered(b, second.turn, steer, second.actionId);
  const third = await model(id, 3);
  const prompt = JSON.stringify(third.data.messages);
  assert.match(prompt, /改名 2/);
  assert.match(prompt, /改称工作室/);
  assert.match(prompt, /请保留原有家具/);
  assert.match(latestPrompt(third).continuation.unapplied, /阅读室/);
  assert.equal(latestPrompt(third).continuation.failure, "请保留原有家具");
  third.text("已更新要求。");
  third.end();
  await a.event("turn_finished", steer.clientId);
  assert.equal(count(id), 3);
  sequence(a);
  sequence(b);
}
async function draftSteer() {
  const id = uuid(),
    ws = await connect(id);
  const old = chat("ORIGINAL-PLAN 单间", {
    designRevision: 31,
    images: ["data:image/jpeg;base64,/9j/"],
    draft: {
      catalog: [
        {
          code: "F1",
          catalogId: "sofa:沙发",
          type: "sofa",
          category: "客厅",
          name: "沙发",
          w: 1800,
          d: 800,
          height: 800,
        },
      ],
    },
  });
  const next = chat("CHANGED-PLAN 增加南窗", { designRevision: 128, steer: { turnId: old.clientId } });
  ws.send(old);
  const first = await model(id, 1);
  first.text('单间朝南。\n<plan>\n{"summary":');
  await ws.event("assistant_delta", old.clientId);
  ws.send(next);
  await ordered(ws, old, next);
  const second = await model(id, 2);
  const request = JSON.stringify(second.data.messages);
  assert.ok(!second.data.tools);
  assert.match(request, /CLOVER_PLAN_V1/);
  assert.match(request, /ORIGINAL-PLAN/);
  assert.match(request, /CHANGED-PLAN/);
  assert.equal(latestPrompt(second).continuation.unfinished.trim(), "单间朝南。");
  assert.ok(request.includes("data:image/jpeg;base64,/9j/"), "original image lost");
  first.text('"late"}</plan>');
  first.end();
  const plan = {
    summary: "南向开间",
    width: 6000,
    depth: 5000,
    walls: [],
    rooms: [{ id: "r1", name: "客厅", mat: "wood", box: [0, 0, 6000, 5000] }],
    openings: [
      { wall: "left", kind: "door", at: 1200, width: 900, into: "right" },
      { wall: "bottom", kind: "window", at: 3000, width: 1600 },
    ],
    furniture: [{ room: "r1", items: [{ code: "F1", back: "up", along: 3000, gap: 0 }] }],
  };
  second.text("南向开间。\n<plan>\n" + JSON.stringify(plan) + "\n</plan>");
  second.end();
  const result = await ws.event("draft_ready", next.clientId);
  await ws.event("turn_finished", next.clientId);
  assert.equal(result.designRevision, 31);
  assert.equal(result.catalogIds.F1, "sofa:沙发");
  assert.deepEqual(result.result, plan);
  assert.equal(ws.has("draft_ready").length, 1);
  assert.equal(ws.has("user_message", next.clientId)[0].draft, true);
  sequence(ws);
}
async function limitsAndRace() {
  const id = uuid(),
    a = await connect(id),
    b = await connect(id);
  const original = chat("原需求", { images: Array(6).fill("data:image/jpeg;base64,/9j/") });
  a.send(original);
  const first = await model(id, 1);
  first.text("正在处理原请求。");
  await b.event("assistant_delta", original.clientId);
  const overflow = chat("合并超限", {
    images: ["data:image/jpeg;base64,/9j/"],
    steer: { turnId: original.clientId },
  });
  const incompatible = chat("文生图", { model: "doubao/seedream-5", steer: { turnId: original.clientId } });
  for (const message of [overflow, incompatible]) {
    b.send(message);
    await b.event("rejected", message.clientId);
  }
  assert.equal(a.has("turn_cancelled").length, 0);
  assert.equal(count(id), 1);
  const second = chat("竞争一", { steer: { turnId: original.clientId } });
  const third = chat("竞争二", { steer: { turnId: original.clientId } });
  a.send(second);
  b.send(third);
  await wait(
    () => a.has("rejected", second.clientId).length || b.has("rejected", third.clientId).length,
    "racing steers",
  );
  const winner = a.has("rejected", second.clientId).length ? third : second;
  await ordered(a, original, winner);
  const last = await model(id, 2);
  first.end();
  last.text("收到补充");
  last.end();
  await b.event("turn_finished", winner.clientId);
  assert.equal(a.has("turn_cancelled").length, 1);
  assert.equal(last.data.messages.at(-1).content.filter((x) => x.type === "image_url").length, 6);
  assert.equal(count(id), 2);
  sequence(a);
  sequence(b);
}
async function restart(previous) {
  const id = uuid(),
    ws = await connect(id),
    active = chat("restart fixture");
  ws.send(active);
  await model(id, 1);
  await ws.event("turn_started", active.clientId);
  const cut = ws.last();
  await stop();
  await start();
  const replay = await connect(previous.id, previous.cut);
  replay.send(previous.next);
  await replay.event("turn_finished", previous.next.clientId);
  const recovered = await connect(id, cut);
  await recovered.event("turn_failed", active.clientId);
  recovered.send(active);
  await sleep(350);
  assert.equal(count(previous.id), 2);
  assert.equal(count(id), 1);
  sequence(replay);
  sequence(recovered);
}
/** Only loopback: temporary SQLite, test HMAC key and a controllable streaming model. */
describe.runIf(process.env.CLOVER_TEST_WRANGLER === "1")("Steer across Durable Object WebSockets", () => {
  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), "clover-steer-run-"));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    target = "http://127.0.0.1:" + server.address().port;
    workerPort = await port();
    inspectorPort = await port();
    await start();
  }, 30000);
  afterAll(async () => {
    await stop();
    server.close();
    server.closeAllConnections();
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }, 15000);

  it("respects proposal claims and rejects stale targets", claims, 15000);
  it("carries draft context, evidence and original revision to the replacement", draftSteer, 15000);
  it("rejects overflow without interruption and serializes simultaneous senders", limitsAndRace, 15000);
  it("orders interruption, acknowledgement and new deltas; deduplicates replay after restart", async () => {
    const previous = await streamAndReplay();
    await restart(previous);
    if (mockError) throw mockError;
  }, 45000);
});
