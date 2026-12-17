import { DurableObject } from "cloudflare:workers";
import { uuid, verifyTicket, type Ticket } from "./ticket";
import { requestModel, userText, type History, type ModelEnv } from "./model";
import { validContent, type ServerMessage, type Content } from "../../src/features/clover-agent/model/protocol";
import type { DesignEdit } from "../../src/features/clover-agent/model/design-edits";
import { findChatModel, IMAGE_MODEL } from "../../src/features/clover-agent/model/models";
import { renderImage } from "./image";

type Bindings = ModelEnv;
type EventData<T> = T extends ServerMessage ? Omit<T, "seq" | "v"> : never;
type SocketState = { projectId: string; sessionId: string; ready: boolean; until: number };
type Snapshot = { rooms: { id: string; name: string }[]; furniture: { id: string; name: string }[]; unit: "mm"; truncated?: boolean };

function validSnapshot(s: Snapshot) {
  return s?.unit === "mm" && Array.isArray(s.rooms) && s.rooms.length <= 50 &&
    Array.isArray(s.furniture) && s.furniture.length <= 100 &&
    [...s.rooms, ...s.furniture].every(x => typeof x?.id === "string" && typeof x.name === "string") &&
    JSON.stringify(s).length <= 50000;
}

function description(snapshot: Snapshot, edits: DesignEdit[]) {
  return edits.map(e => {
    const target = (e.kind === "room" ? snapshot.rooms : snapshot.furniture).find(x => x.id === e.id);
    if (!target) throw new Error("unknown target");
    const changes = e.name ? ["改名为「" + e.name + "」"] : [];
    if (e.kind === "furniture") {
      if (e.color) changes.push("颜色改为 " + e.color);
      if (e.dx) changes.push((e.dx > 0 ? "向右" : "向左") + Math.abs(e.dx) + " mm");
      if (e.dy) changes.push((e.dy > 0 ? "向下" : "向上") + Math.abs(e.dy) + " mm");
    }
    return target.name + "：" + changes.join("，");
  }).join("\n");
}

export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    const configured = !!(env.ENTER_AI_TOKEN || env.CLOVER_GATEWAY_KEY) && /^[\da-f]{64}$/i.test(env.CLOVER_TICKET_SECRET);
    if (pathname === "/health") return Response.json({ service: "clover-agent", configured });
    const sessionId = /^\/ws\/([^/]+)$/.exec(pathname)?.[1];
    if (!uuid(sessionId)) return new Response(null, { status: 404 });
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
    if (!configured) return new Response(null, { status: 503 });
    // Authenticate before allocating a Durable Object. Never put the bearer ticket in a URL.
    const [protocol, ticket] = (req.headers.get("Sec-WebSocket-Protocol") ?? "").split(/,\s*/);
    const claims = protocol === "clover.v1" && await verifyTicket(ticket, env.CLOVER_TICKET_SECRET, sessionId, Math.floor(Date.now() / 1000));
    if (!claims) return new Response(null, { status: 401 });
    const session = env.SESSIONS.getByName([claims.sub, claims.projectId, sessionId].join(":"));
    return session.fetch("https://session.internal/", { headers: { Upgrade: "websocket", "X-Claims": JSON.stringify(claims) } });
  },
} satisfies ExportedHandler<Bindings>;

export class CloverSession extends DurableObject<Bindings> {
  private sql: SqlStorage;
  private task?: { id: string; abort: AbortController };

  constructor(ctx: DurableObjectState, env: Bindings) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY, expires INTEGER);
      CREATE TABLE IF NOT EXISTS turns (id TEXT PRIMARY KEY, started INTEGER, prompt TEXT, reply TEXT, action TEXT);
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, turn TEXT, body TEXT);
      CREATE INDEX IF NOT EXISTS by_turn ON events(turn);
    `);
    // A restart cannot resume a half-read upstream stream. Finish it explicitly, never bill twice.
    for (const { id } of this.sql.exec<{ id: string }>("SELECT id FROM turns WHERE reply IS NULL")) {
      this.failed(id, "上次回复意外中断，请重试。");
    }
  }

  fetch(req: Request) {
    const claims: Ticket = JSON.parse(req.headers.get("X-Claims")!);
    const now = Math.floor(Date.now() / 1000);
    this.sql.exec("DELETE FROM tickets WHERE expires <= ?", now);
    if (claims.exp <= now || !this.sql.exec("INSERT OR IGNORE INTO tickets VALUES (?, ?)", claims.jti, claims.exp).rowsWritten) {
      return new Response(null, { status: 401 });
    }
    if (this.ctx.getWebSockets().length >= 8) return new Response(null, { status: 429 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      projectId: claims.projectId, sessionId: claims.sessionId, ready: false, until: Date.now() + 900_000,
    } satisfies SocketState);
    return new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": "clover.v1" } });
  }

  private publish(turn: string, event: EventData<ServerMessage>) {
    const body = JSON.stringify({ v: 1, ...event });
    const { seq } = this.sql.exec<{ seq: number }>("INSERT INTO events (turn, body) VALUES (?, ?) RETURNING seq", turn, body).one();
    const message = JSON.stringify({ ...event, v: 1, seq });
    for (const ws of this.ctx.getWebSockets()) {
      const state: SocketState = ws.deserializeAttachment();
      if (!state.ready || state.until <= Date.now()) continue;
      try { ws.send(message); } catch { /* The persisted event is replayed on reconnect. */ }
    }
  }

  private failed(turnId: string, message: string) {
    this.sql.exec("UPDATE turns SET reply='' WHERE id=?", turnId);
    this.publish(turnId, { type: "turn_failed", turnId, message, retryable: true });
  }

  private replay(ws: WebSocket, state: SocketState, lastSeq: number) {
    let seq = lastSeq;
    if (!lastSeq) seq = this.history(ws, 0);
    else {
      for (const row of this.sql.exec<{ seq: number; body: string }>("SELECT seq, body FROM events WHERE seq > ? ORDER BY seq", lastSeq)) {
        seq = row.seq;
        ws.send(JSON.stringify({ ...JSON.parse(row.body), seq }));
      }
    }
    ws.serializeAttachment({ ...state, ready: true });
    ws.send(JSON.stringify({ v: 1, type: "ready", sessionId: state.sessionId, seq: seq || lastSeq }));
  }

  // Page by whole turns, not token events. Historical frames do not advance the live replay cursor.
  private history(ws: WebSocket, before: number) {
    const page = this.sql.exec<{ n: number }>(
      "SELECT rowid AS n FROM turns WHERE rowid < ? ORDER BY rowid DESC LIMIT 21",
      before || Number.MAX_SAFE_INTEGER,
    ).toArray();
    const min = page[Math.min(19, page.length - 1)]?.n ?? 0;
    let seq = 0;
    for (const row of this.sql.exec<{ seq: number; body: string }>(
      "SELECT seq,body FROM events WHERE turn IN (SELECT id FROM turns WHERE rowid BETWEEN ? AND ?) ORDER BY seq",
      min, page[0]?.n ?? 0,
    )) {
      seq = row.seq;
      const data = JSON.stringify({ ...JSON.parse(row.body), seq });
      ws.send(before ? "history:" + data : data);
    }
    ws.send(JSON.stringify({ v: 1, type: "history_end", seq: 0, before: page.length > 20 ? min : 0 }));
    return seq;
  }

  webSocketClose(ws: WebSocket) {
    ws.close(1000);
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const state: SocketState = ws.deserializeAttachment();
    if (Date.now() >= state.until) return ws.close(4001, "renew");
    if (raw === "ping" && state.ready) return ws.send("pong");
    if (typeof raw !== "string" || raw.length > 1_700_000) return ws.close(1009, "invalid size");
    let msg;
    try { msg = JSON.parse(raw); } catch { return ws.close(1007, "invalid JSON"); }
    if (msg?.v !== 1) return ws.close(1008, "version");
    if (!state.ready) {
      if (msg.type !== "hello" || msg.projectId !== state.projectId || !Number.isSafeInteger(msg.lastSeq) || msg.lastSeq < 0) {
        return ws.close(1008, "invalid handshake");
      }
      return this.replay(ws, state, msg.lastSeq);
    }
    if (msg.type === "history" && Number.isSafeInteger(msg.before) && msg.before > 0) {
      this.history(ws, msg.before);
      return;
    }
    if (msg.type === "cancel") {
      if (this.task && this.task.id === msg.turnId) this.task.abort.abort();
      return;
    }
    if (msg.type === "confirm_action" && uuid(msg.actionId) && typeof msg.approved === "boolean" && typeof msg.message === "string") {
      const row = this.sql.exec<{ id: string }>("UPDATE turns SET action=NULL WHERE action=? RETURNING id", msg.actionId).toArray()[0];
      if (row) this.publish(row.id, { type: "action_result", actionId: msg.actionId, approved: msg.approved, message: msg.message.slice(0, 300) });
      return;
    }
    if (msg.type === "resolve_comment" && typeof msg.commentId === "string" && msg.commentId.length <= 100) {
      const row = this.sql.exec<{ turn: string }>(`SELECT turn FROM events WHERE json_extract(body,'$.type')='user_message'
        AND EXISTS (SELECT 1 FROM json_each(body,'$.comments') WHERE json_extract(value,'$.id')=?) LIMIT 1`, msg.commentId).toArray()[0];
      if (row && !this.sql.exec("SELECT 1 FROM events WHERE turn=? AND json_extract(body,'$.commentId')=?", row.turn, msg.commentId).toArray().length) {
        this.publish(row.turn, { type: "comment_update", commentId: msg.commentId, status: "resolved" });
      }
      return;
    }
    if (msg.type !== "user_message" || !uuid(msg.clientId)) return ws.close(1008, "invalid message");
    const { clientId: turnId, snapshot, designRevision, text, comments, images } = msg;
    if (this.sql.exec("SELECT 1 FROM turns WHERE id=?", turnId).toArray().length) return;
    const content = { text, comments, images, quotes: msg.quotes };
    const model = findChatModel(msg.model ?? this.env.ENTER_AI_MODEL);
    const invalidImagePrompt = model?.id === IMAGE_MODEL &&
      (typeof text !== "string" || !text.trim() || text.length > 2000 || images?.length || comments?.length || msg.quotes?.length);
    const recent = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM turns WHERE started>?", Date.now() - 60_000).one().n;
    if (this.task || recent >= 10 || !model || invalidImagePrompt || !validContent(content) || !validSnapshot(snapshot) ||
        !Number.isSafeInteger(designRevision) || new TextEncoder().encode(raw).length > 1_800_000) {
      const message = this.task ? "另一个窗口正在生成回复，请稍后重试。" : recent >= 10 ? "发送频繁，请稍后重试。" : "内容不符合要求，请减少图片或评论。";
      // A rejected submission is not a turn. Don't retain it or broadcast it to other tabs.
      ws.send(JSON.stringify({ v: 1, type: "rejected", seq: 0, turnId, message }));
      return;
    }
    await this.start(state.sessionId, turnId, content, snapshot, designRevision, model);
  }

  private async start(sessionId: string, turnId: string, content: Content, snapshot: Snapshot, designRevision: number,
    model: { id: string; name: string }) {
    const history: History = [];
    for (const row of this.sql.exec<{ prompt: string; reply: string }>(
      "SELECT prompt, reply FROM turns WHERE reply <> '' ORDER BY started DESC LIMIT 6",
    )) history.unshift({ role: "user", content: row.prompt.slice(0, 3000) }, { role: "assistant", content: row.reply.slice(0, 3000) });

    const abort = new AbortController();
    this.task = { id: turnId, abort };
    this.sql.exec("UPDATE turns SET action=NULL WHERE action IS NOT NULL");
    const started = Date.now();
    this.sql.exec("INSERT INTO turns (id, started, prompt) VALUES (?, ?, ?)", turnId, started, userText(content));
    this.sql.exec("DELETE FROM events WHERE turn IN (SELECT id FROM turns ORDER BY rowid DESC LIMIT -1 OFFSET 200)");
    this.sql.exec("DELETE FROM turns WHERE rowid <= (SELECT rowid FROM turns ORDER BY rowid DESC LIMIT 1 OFFSET 200)");
    this.publish(turnId, { type: "user_message", turnId, model: model.id, ...content });
    this.publish(turnId, { type: "turn_started", turnId });
    const callId = crypto.randomUUID();
    const image = model.id === IMAGE_MODEL;
    this.publish(turnId, { type: "tool_started", turnId, callId, name: image ? "render_image" : "read_design",
      title: image ? "生成设计图" : "读取当前方案" });
    const summary = (snapshot.truncated ? "部分方案：" : "") + snapshot.rooms.length + " 个房间，" +
      snapshot.furniture.length + " 件家具";
    if (!image) this.publish(turnId, { type: "tool_finished", turnId, callId, status: "succeeded", summary });
    let reply = "", pending = "", last = 0;
    const flush = () => {
      if (pending) this.publish(turnId, { type: "assistant_delta", turnId, delta: pending });
      pending = "";
      last = Date.now();
    };
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(image ? 240_000 : 90_000)]);
    try {
      await this.ctx.storage.setAlarm(Date.now() + 30 * 86400_000);
      if (image) {
        const url = await renderImage(this.env, sessionId, content.text, signal);
        signal.throwIfAborted();
        this.sql.exec("UPDATE turns SET reply=? WHERE id=?", "已生成设计图", turnId);
        this.publish(turnId, { type: "tool_finished", turnId, callId, status: "succeeded",
          summary: model.name + " · 用时 " + ((Date.now() - started) / 1000).toFixed(1) + " 秒" });
        this.publish(turnId, { type: "generated_image", turnId, url });
        this.publish(turnId, { type: "turn_finished", turnId });
        return;
      }
      const edits = await requestModel(this.env, sessionId, history, content, snapshot, signal, delta => {
        signal.throwIfAborted();
        pending += delta;
        reply += delta;
        if (reply.length > 32000) throw new Error("oversized response");
        if (Date.now() - last >= 65) flush();
      }, model.id);
      signal.throwIfAborted();
      flush();
      const actionId = edits ? crypto.randomUUID() : null;
      if (edits && actionId) {
        const text = description(snapshot, edits);
        this.publish(turnId, { type: "proposal", turnId, actionId, edits, text, designRevision });
        reply += "\n提案（应用情况以当前快照为准）：" + text;
      }
      this.sql.exec("UPDATE turns SET reply=?, action=? WHERE id=?", reply, actionId, turnId);
      this.publish(turnId, { type: "tool_finished", turnId, callId, status: "succeeded",
        summary: summary + "\n" + model.name + " · 本轮用时 " + ((Date.now() - started) / 1000).toFixed(1) + " 秒" });
      this.publish(turnId, { type: "turn_finished", turnId });
    } catch (err) {
      if (abort.signal.aborted) {
        this.sql.exec("UPDATE turns SET reply='' WHERE id=?", turnId);
        this.publish(turnId, { type: "turn_cancelled", turnId });
      } else {
        const status = err instanceof Error && /^HTTP \d{3}$/.test(err.message) ? err.message : "stream";
        console.warn({ event: "upstream_failed", status });
        if (image) {
          this.sql.exec("UPDATE turns SET reply='' WHERE id=?", turnId);
          this.publish(turnId, { type: "turn_failed", turnId, message: "未取得生成结果，任务可能已提交，请勿重复生成。" });
        } else this.failed(turnId, signal.aborted ? "模型响应超时，请重试。" : "这次回复未完成，请重试。");
      }
    } finally {
      this.task = undefined;
    }
  }

  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}
