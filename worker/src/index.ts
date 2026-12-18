import { DurableObject } from "cloudflare:workers";
import { uuid, verifyTicket, type Ticket } from "./ticket";
import { ProposalError, requestModel, userText, type History, type ModelContext, type ModelEnv } from "./model";
import { continueContent, validContent, type ServerMessage, type Content } from "../../src/features/clover-agent/model/protocol";
import type { DesignEdit } from "../../src/features/clover-agent/model/design-edits";
import { findChatModel, IMAGE_MODEL } from "../../src/features/clover-agent/model/models";
import { renderImage } from "./image";
import { messageContext, isDraft, validSteerTarget } from "./context";
import { requestDraft, validDraft, type DraftRequest } from "./draft";

type Bindings = ModelEnv;
type EventData<T> = T extends ServerMessage ? Omit<T, "seq" | "v"> : never;
type SocketState = { projectId: string; sessionId: string; ready: boolean; until: number };
type Named = { id: string; name: string };
type Snapshot = {
  rooms: Named[]; furniture: (Named & { geometryLocked?: boolean })[];
  catalog?: Named[]; floors?: Named[];
  unit: "mm"; truncated?: boolean;
};

function validSnapshot(s: Snapshot) {
  return s?.unit === "mm" && Array.isArray(s.rooms) && s.rooms.length <= 50 &&
    Array.isArray(s.furniture) && s.furniture.length <= 100 &&
    (s.catalog === undefined || Array.isArray(s.catalog)) && (s.floors === undefined || Array.isArray(s.floors)) &&
    [...s.rooms, ...s.furniture, ...(s.catalog ?? []), ...(s.floors ?? [])]
      .every(x => typeof x?.id === "string" && typeof x.name === "string") &&
    JSON.stringify(s).length <= 50000;
}

function description(snapshot: Snapshot, edits: DesignEdit[]) {
  const requireTarget = <T extends Named>(list: T[] | undefined, id: string, label: string) => {
    const target = list?.find(x => x.id === id);
    if (!target) throw new ProposalError("没有找到指定的" + label + "，请重新选择后再试。");
    return target;
  };
  return edits.map(e => {
    const changes: string[] = [];
    if (e.kind === "room") {
      const room = requireTarget(snapshot.rooms, e.id, "房间");
      if (e.name) changes.push("改名为「" + e.name + "」");
      if (e.mat) changes.push("地面改为" + requireTarget(snapshot.floors, e.mat, "地材").name);
      return room.name + "：" + changes.join("，");
    }
    const target = e.kind === "add_furniture"
      ? requireTarget(snapshot.catalog, e.catalogId, "目录商品")
      : requireTarget(snapshot.furniture, e.id, "家具");
    if ("geometryLocked" in target && target.geometryLocked &&
      (e.kind === "delete_furniture" || e.kind === "furniture" && (e.dx || e.dy || e.roomId || e.w || e.d || e.height || e.rot !== undefined))) {
      throw new ProposalError("组合内家具或楼梯不支持单独移动、变形或删除。");
    }
    if (e.kind === "delete_furniture") return "删除「" + target.name + "」";
    const room = e.roomId && requireTarget(snapshot.rooms, e.roomId, "房间").name;
    if (e.kind === "add_furniture") {
      changes.push("添加至" + room);
      changes.push(e.cx === undefined ? "自动选位" : "中心 (" + e.cx + ", " + e.cy + ") mm");
    } else {
      if (room) changes.push("移至" + room + (e.dx || e.dy ? "" : "（自动选位）"));
      if (e.dx) changes.push((e.dx > 0 ? "向右" : "向左") + Math.abs(e.dx) + " mm");
      if (e.dy) changes.push((e.dy > 0 ? "向下" : "向上") + Math.abs(e.dy) + " mm");
    }
    if (e.w) changes.push("宽 " + e.w + " mm");
    if (e.d) changes.push("深 " + e.d + " mm");
    if (e.height) changes.push("高 " + e.height + " mm");
    if (e.rot !== undefined) changes.push("转至 " + e.rot + "°");
    if (e.name) changes.push("改名为「" + e.name + "」");
    if (e.color) changes.push("颜色改为 " + e.color);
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
  private task?: {
    id: string; abort: AbortController; input: Content; reply: string;
    draft?: DraftRequest; designRevision: number; image: boolean;
  };

  constructor(ctx: DurableObjectState, env: Bindings) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY, expires INTEGER);
      CREATE TABLE IF NOT EXISTS turns (id TEXT PRIMARY KEY, started INTEGER, prompt TEXT, reply TEXT, action TEXT);
      CREATE TABLE IF NOT EXISTS action_claims (action TEXT PRIMARY KEY, claim TEXT NOT NULL, expires INTEGER NOT NULL);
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
    ws.send(JSON.stringify({ v: 1, type: "ready", sessionId: state.sessionId, seq: seq || lastSeq, steer: true }));
  }

  // Page by whole turns, not token events. Historical frames do not advance the live replay cursor.
  private history(ws: WebSocket, before: number) {
    const pageSize = 10;
    const page = this.sql.exec<{ n: number }>(
      "SELECT rowid AS n FROM turns WHERE rowid < ? ORDER BY rowid DESC LIMIT ?",
      before || Number.MAX_SAFE_INTEGER, pageSize + 1,
    ).toArray();
    const min = page[Math.min(pageSize, page.length) - 1]?.n ?? 0;
    let seq = 0;
    for (const row of this.sql.exec<{ seq: number; body: string }>(
      "SELECT seq,body FROM events WHERE turn IN (SELECT id FROM turns WHERE rowid BETWEEN ? AND ?) ORDER BY seq",
      min, page[0]?.n ?? 0,
    )) {
      seq = row.seq;
      const data = JSON.stringify({ ...JSON.parse(row.body), seq });
      ws.send(before ? "history:" + data : data);
    }
    ws.send(JSON.stringify({ v: 1, type: "history_end", seq: 0, before: page.length > pageSize ? min : 0 }));
    return seq;
  }

  webSocketClose(ws: WebSocket) {
    ws.close(1000);
  }

  private finishAction(actionId: string, claimId: string | undefined, approved: boolean, message: string) {
    const lock = this.sql.exec<{ claim: string }>("SELECT claim FROM action_claims WHERE action=?", actionId).toArray()[0];
    // Legacy v1 clients may finish an unclaimed action, but can never consume another tab's grant.
    if (lock?.claim !== claimId) return;
    this.sql.exec("DELETE FROM action_claims WHERE action=?", actionId);
    const row = this.sql.exec<{ id: string }>("UPDATE turns SET action=NULL WHERE action=? RETURNING id", actionId).toArray()[0];
    if (row) this.publish(row.id, { type: "action_result", actionId, approved, message: message.slice(0, 300) });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const state: SocketState = ws.deserializeAttachment();
    if (Date.now() >= state.until) return ws.close(4001, "renew");
    // A lost receipt is ambiguous: close the proposal without letting a second browser apply it.
    const expired = this.sql.exec<{ action: string; claim: string }>(
      "SELECT action, claim FROM action_claims WHERE expires <= ?", Date.now(),
    ).toArray();
    for (const item of expired) this.finishAction(item.action, item.claim, false, "确认超时，未收到编辑器回执，请核对当前方案。");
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
    if (msg.type === "claim_action" && uuid(msg.actionId) && uuid(msg.claimId)) {
      const granted = this.sql.exec(
        "INSERT OR IGNORE INTO action_claims (action, claim, expires) SELECT action, ?, ? FROM turns WHERE action=? RETURNING action",
        msg.claimId, Date.now() + 15_000, msg.actionId,
      ).toArray().length === 1;
      ws.send(JSON.stringify({ v: 1, type: "claim_result", actionId: msg.actionId, claimId: msg.claimId, granted, seq: 0 }));
      return;
    }
    if (msg.type === "confirm_action" && uuid(msg.actionId) && (msg.claimId === undefined || uuid(msg.claimId)) &&
        typeof msg.approved === "boolean" && typeof msg.message === "string") {
      this.finishAction(msg.actionId, msg.claimId, msg.approved, msg.message);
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
    if (msg.type === "seed_draft") {
      if (!isDraft(msg.turns) || this.sql.exec("SELECT 1 FROM turns LIMIT 1").toArray().length) return;
      // Home has already generated the plan. Import the transcript once, without running another model.
      for (let i = 0; i < msg.turns.length; i += 2) {
        const turnId = crypto.randomUUID();
        const input = { text: msg.turns[i].text, images: [], comments: [] };
        const delta = msg.turns[i + 1].text;
        this.sql.exec("INSERT INTO turns (id,started,prompt,reply) VALUES (?,?,?,?)",
          turnId, Date.now() - msg.turns.length + i, userText(input), delta);
        this.publish(turnId, { type: "user_message", turnId, ...input });
        this.publish(turnId, { type: "turn_started", turnId });
        this.publish(turnId, { type: "assistant_delta", turnId, delta });
        this.publish(turnId, { type: "turn_finished", turnId });
      }
      await this.ctx.storage.setAlarm(Date.now() + 30 * 86400_000);
      return;
    }
    if (msg.type !== "user_message" || !uuid(msg.clientId)) return ws.close(1008, "invalid message");
    const { clientId: turnId, designRevision, text, comments, images, draft, steer } = msg;
    const snapshot = msg.snapshot ?? (draft ? { unit: "mm", rooms: [], furniture: [] } : undefined);
    if (this.sql.exec("SELECT 1 FROM turns WHERE id=?", turnId).toArray().length) return;
    const reject = (message: string) => ws.send(JSON.stringify({ v: 1, type: "rejected", seq: 0, turnId, message }));
    if (this.sql.exec("SELECT 1 FROM action_claims LIMIT 1").toArray().length) {
      return reject("正在确认上一个提案，请稍后重试。");
    }
    const content = { text, comments, images, quotes: msg.quotes };
    const model = findChatModel(msg.model ?? this.env.ENTER_AI_MODEL);
    const invalidImagePrompt = model?.id === IMAGE_MODEL &&
      (typeof text !== "string" || !text.trim() || text.length > 2000 || images?.length || comments?.length || msg.quotes?.length);
    const invalidDraft = draft !== undefined &&
      (!validDraft(draft) || model?.id === IMAGE_MODEL);
    const recent = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM turns WHERE started>?", Date.now() - 60_000).one().n;
    const context: ModelContext | null = messageContext(msg);
    if (steer !== undefined && (!validSteerTarget(steer) || draft || model?.id === IMAGE_MODEL)) return reject("无法引导该任务。");
    if (!context || (this.task && !steer) || recent >= 10 || !model || invalidImagePrompt || invalidDraft || !validContent(content) || !validSnapshot(snapshot) ||
        !Number.isSafeInteger(designRevision) || new TextEncoder().encode(raw).length > 1_800_000) {
      const message = this.task && !steer ? "另一个窗口正在生成回复，请稍后重试。" : recent >= 10 ? "发送频繁，请稍后重试。" : "内容不符合要求，请减少图片或评论。";
      // A rejected submission is not a turn. Don't retain it or broadcast it to other tabs.
      return reject(message);
    }
    // Keep validation, retiring the target, and persisting the replacement in one
    // synchronous DO turn. A stale request cannot cancel a newer turn or claim.
    if (steer?.actionId) {
      const proposal = this.sql.exec<{ reply: string }>("SELECT reply FROM turns WHERE id=? AND action=?",
        steer.turnId, steer.actionId).toArray()[0];
      if (!proposal || this.task) return reject("原提案已变化，消息仍在队列中。");
      context.continuation = { unapplied: proposal.reply.slice(-2500), failure: steer.feedback };
      this.finishAction(steer.actionId, undefined, false, "已按新要求继续，未应用此提案");
    } else if (steer) {
      const active = this.task;
      if (!active || active.id !== steer.turnId || active.abort.signal.aborted || active.image) {
        return reject("当前任务已变化，消息仍在队列中。");
      }
      const input = continueContent(active.input, content);
      if (!input) return reject("合并后的内容超限，请减少文字或附件。");
      context.continuation = { unfinished: active.reply.slice(-2000) };
      active.abort.abort();
      this.sql.exec("UPDATE turns SET reply='' WHERE id=?", active.id);
      this.publish(active.id, { type: "turn_cancelled", turnId: active.id, steered: true });
      return this.start(state.sessionId, turnId, content, snapshot,
        active.draft ? active.designRevision : designRevision, model, context, active.draft, input, active.id);
    } else if (this.sql.exec("SELECT 1 FROM turns WHERE action IS NOT NULL LIMIT 1").toArray().length) {
      return reject("还有待处理的提案，请先确认或引导发送。");
    }
    return this.start(state.sessionId, turnId, content, snapshot, designRevision, model, context, draft);
  }

  private async start(sessionId: string, turnId: string, content: Content, snapshot: Snapshot, designRevision: number,
    model: { id: string; name: string }, context: ModelContext, draft?: DraftRequest, input = content, steerFrom?: string) {
    const history: History = [];
    for (const row of this.sql.exec<{ prompt: string; reply: string }>(
      "SELECT prompt, reply FROM turns WHERE reply <> '' ORDER BY started DESC LIMIT 6",
    )) history.unshift({ role: "user", content: row.prompt.slice(0, 3000) }, { role: "assistant", content: row.reply.slice(0, 3000) });

    const abort = new AbortController();
    const image = model.id === IMAGE_MODEL;
    const task = { id: turnId, abort, draft, designRevision, image, input, reply: "" };
    this.task = task;
    const started = Date.now();
    this.sql.exec("INSERT INTO turns (id, started, prompt) VALUES (?, ?, ?)", turnId, started, userText(input));
    this.sql.exec("DELETE FROM events WHERE turn IN (SELECT id FROM turns ORDER BY rowid DESC LIMIT -1 OFFSET 200)");
    this.sql.exec("DELETE FROM turns WHERE rowid <= (SELECT rowid FROM turns ORDER BY rowid DESC LIMIT 1 OFFSET 200)");
    this.publish(turnId, { type: "user_message", turnId, model: model.id, steerFrom, ...content, ...(draft ? { draft: true } : {}) });
    this.publish(turnId, { type: "turn_started", turnId });
    let callId = crypto.randomUUID();
    this.publish(turnId, { type: "tool_started", turnId, callId,
      name: draft ? "draft_layout" : image ? "render_image" : "read_design",
      title: draft ? (input.images.length ? "分析参考图与空间分区" : "设计空间分区") : image ? "生成设计图" : "读取当前方案" });
    const summary = (snapshot.truncated ? "部分方案：" : "") + snapshot.rooms.length + " 个房间，" +
      snapshot.furniture.length + " 件家具" + (context.assistant ? " · " + context.assistant.name : "");
    if (!image && !draft) this.publish(turnId, { type: "tool_finished", turnId, callId, status: "succeeded", summary });
    if (!image && context.knowledge?.length) {
      const ref = crypto.randomUUID();
      this.publish(turnId, { type: "tool_started", turnId, callId: ref, name: "knowledge",
        title: "参考 " + context.knowledge.length + " 条资料" });
      this.publish(turnId, { type: "tool_finished", turnId, callId: ref, status: "succeeded",
        summary: context.knowledge.map((hit, i) => "[" + (i + 1) + "] " + hit.title).join("\n") });
    }
    let pending = "", last = 0;
    const flush = () => {
      if (pending) this.publish(turnId, { type: "assistant_delta", turnId, delta: pending });
      pending = "";
      last = Date.now();
    };
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(image ? 240_000 : 90_000)]);
    try {
      await this.ctx.storage.setAlarm(Date.now() + 30 * 86400_000);
      signal.throwIfAborted();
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
      const emit = (delta: string) => {
        signal.throwIfAborted();
        pending += delta;
        task.reply += delta;
        if (task.reply.length > 32000) throw new Error("oversized response");
        if (Date.now() - last >= 65) flush();
      };
      if (draft) {
        const { result, items } = await requestDraft(this.env, sessionId, model.id, input, draft, context, signal, emit, () => {
          signal.throwIfAborted();
          flush();
          this.publish(turnId, { type: "tool_finished", turnId, callId, status: "succeeded",
            summary: "已生成分区构想" + (context.assistant ? " · " + context.assistant.name : "") });
          callId = crypto.randomUUID();
          this.publish(turnId, { type: "tool_started", turnId, callId, name: "draft_plan", title: "编排墙体、门窗和家具" });
        });
        signal.throwIfAborted();
        const catalogIds = Object.fromEntries(draft.catalog.map(entry => [entry.code, entry.catalogId]));
        this.sql.exec("UPDATE turns SET reply=? WHERE id=?", task.reply, turnId);
        this.publish(turnId, { type: "tool_finished", turnId, callId, status: "succeeded",
          summary: `${result.rooms.length} 个空间、${result.openings.length} 处门窗、${items} 件家具 · ${model.name}` });
        this.publish(turnId, { type: "draft_ready", turnId, designRevision, result, catalogIds });
        this.publish(turnId, { type: "turn_finished", turnId });
        return;
      }
      const edits = await requestModel(this.env, sessionId, history, input, snapshot, signal, emit, model.id, context);
      signal.throwIfAborted();
      flush();
      const actionId = edits ? crypto.randomUUID() : null;
      if (edits && actionId) {
        const text = description(snapshot, edits);
        this.publish(turnId, { type: "proposal", turnId, actionId, edits, text, designRevision });
        task.reply += "\n提案（应用情况以当前快照为准）：" + text;
      }
      this.sql.exec("UPDATE turns SET reply=?, action=? WHERE id=?", task.reply, actionId, turnId);
      this.publish(turnId, { type: "tool_finished", turnId, callId, status: "succeeded",
        summary: summary + "\n" + model.name + " · 本轮用时 " + ((Date.now() - started) / 1000).toFixed(1) + " 秒" });
      this.publish(turnId, { type: "turn_finished", turnId });
    } catch (err) {
      if (this.task !== task) return;
      if (draft && !abort.signal.aborted) this.publish(turnId, {
        type: "tool_finished", turnId, callId, status: "failed", summary: "未取得完整户型草稿",
      });
      if (abort.signal.aborted) {
        this.sql.exec("UPDATE turns SET reply='' WHERE id=?", turnId);
        this.publish(turnId, { type: "turn_cancelled", turnId });
      } else if (err instanceof ProposalError) {
        this.failed(turnId, err.message);
      } else {
        const status = err instanceof Error && /^HTTP \d{3}$/.test(err.message) ? err.message : "stream";
        console.warn({ event: "upstream_failed", status });
        if (image) {
          this.sql.exec("UPDATE turns SET reply='' WHERE id=?", turnId);
          this.publish(turnId, { type: "turn_failed", turnId, message: "未取得生成结果，任务可能已提交，请勿重复生成。" });
        } else this.failed(turnId, signal.aborted ? "模型响应超时，请重试。" : "这次回复未完成，请重试。");
      }
    } finally {
      if (this.task === task) this.task = undefined;
    }
  }

  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}
