import { reconnectDelay } from "@/lib/state-machine";
import { connectionMachine, type ConnectionState, type ConnectionEvent } from "../model/connection";
import { encodeClientMessage, parseServerMessage, type ClientMessage, type ServerMessage, type DraftTurn } from "../model/protocol";
import { requestSessionTicket, type ChatSession } from "./session";

type Listener = {
  onSession?: (session: ChatSession) => void;
  onHistory?: (before: number, events: ServerMessage[]) => void;
  onState: (state: ConnectionState, reason: string) => void;
  onEvent: (event: ServerMessage) => void;
};

// Only new cloud projects get a transcript. Keep it in memory until that session acknowledges it.
const seeds = new Map<string, { turns: DraftTurn[]; sessionId?: string }>();
export function seedDraft(projectId: string, transcript: DraftTurn[]) {
  const turns = transcript.slice(-12).map(({ role, text }) => ({ role, text: text.slice(0, 4000) }));
  if (turns.length) seeds.set(projectId, { turns });
}

/** One instance per mounted project. Only the server's persisted acknowledgement clears the outbox. */
export function openChat(projectId: string, listener: Listener, sessionId?: string) {
  let stopped = false;
  let state = connectionMachine.initial;
  let latest = 0;
  let initialized = false;
  let failures = 0;
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout>;
  let heartbeat: ReturnType<typeof setInterval>;
  let lastSeen = 0;
  let supportsSteer = false;
  const pending = new Map<string, { frame: string; steer: boolean }>();
  let claim: { actionId: string; claimId: string; settle: (granted: boolean) => void } | null = null;

  function transition(event: ConnectionEvent, reason = "") {
    const next = connectionMachine.step(state, event);
    if (!next.accepted || stopped) return;
    state = next.state;
    if (state === "expired" || state === "unavailable") pending.clear();
    listener.onState(state, reason);
  }

  function send(message: ClientMessage, key?: string) {
    if (stopped || state !== "online" || socket?.readyState !== WebSocket.OPEN) return false;
    const steer = message.type === "user_message" && !!message.steer;
    if (steer && !supportsSteer) return false;
    const frame = encodeClientMessage(message);
    try {
      socket.send(frame);
    } catch {
      if (message.type === "confirm_action" && key) pending.set(key, { frame, steer });
      socket.close();
      return false;
    }
    if (key) pending.set(key, { frame, steer });
    return true;
  }

  // 授权只属于本次连接，不进入重发队列；只有编辑结果回执可以断线重发。
  async function claimAction(actionId: string): Promise<string | null> {
    if (claim || pending.has(actionId)) return null;
    const claimId = crypto.randomUUID();
    const deadline = Date.now() + 5000;
    if (!send({ v: 1, type: "claim_action", actionId, claimId })) return null;
    return new Promise(resolve => {
      const timeout = setTimeout(() => settle(false), 5000);
      function settle(granted: boolean) {
        clearTimeout(timeout);
        claim = null;
        resolve(granted && Date.now() < deadline && socket?.readyState === WebSocket.OPEN ? claimId : null);
      }
      claim = { actionId, claimId, settle };
    });
  }

  function disconnected() {
    claim?.settle(false);
    clearTimeout(timer);
    clearInterval(heartbeat);
    if (stopped) return;
    socket = null;
    transition("close");
    if (++failures > 6) return transition("fail", "无法连接对话服务，请检查网络");
    timer = setTimeout(connect, reconnectDelay(failures - 1));
  }

  async function connect() {
    if (stopped) return;
    clearTimeout(timer);
    transition(state === "idle" ? "connect" : "retry");
    const outcome = await requestSessionTicket(projectId, sessionId);
    if (stopped) return;
    if (outcome.kind === "unauthorized") return transition("reject", outcome.message);
    if (outcome.kind !== "ticket") {
      if (outcome.transient) return disconnected();
      return transition("fail", outcome.message);
    }
    sessionId = outcome.session.id;
    const draft = seeds.get(projectId);
    if (draft && !draft.sessionId) draft.sessionId = sessionId;
    listener.onSession?.(outcome.session);
    transition("ticket");
    try {
      const address = new URL(outcome.url);
      const local = ["127.0.0.1", "localhost", "[::1]"].includes(address.hostname);
      if (address.protocol !== "wss:" && !(local && address.protocol === "ws:")) throw new Error();
      const ws = new WebSocket(address, ["clover.v1", outcome.ticket]);
      const history: ServerMessage[] = [];
      socket = ws;
      timer = setTimeout(() => ws.close(), 15000);
      ws.onopen = () => {
        if (stopped) return ws.close();
        // Initial replay also carries the older-page cursor. Retry it in full if the handshake was interrupted.
        ws.send(encodeClientMessage({ v: 1, type: "hello", projectId, lastSeq: initialized ? latest : 0 }));
      };
      ws.onclose = () => { if (ws === socket) disconnected(); };
      ws.onmessage = e => {
        if (stopped || socket !== ws) return;
        lastSeen = Date.now();
        if (e.data === "pong") return;
        if (typeof e.data !== "string") return;
        if (e.data.startsWith("history:")) {
          const old = parseServerMessage(e.data.slice(8));
          if (old) history.push(old);
          return;
        }
        const msg = parseServerMessage(e.data);
        if (!msg) return;
        if (msg.type === "claim_result") {
          if (claim?.actionId === msg.actionId && claim.claimId === msg.claimId) claim.settle(msg.granted);
          return;
        }
        if (msg.type === "history_end") {
          listener.onHistory?.(msg.before, history.splice(0));
          return;
        }
        if (msg.type === "rejected") {
          if (pending.delete(msg.turnId)) listener.onEvent(msg);
          return;
        }
        if (msg.type === "ready") {
          if (msg.sessionId !== sessionId) return ws.close();
          if (state !== "connecting") return;
          clearTimeout(timer);
          initialized = true;
          failures = 0;
          if (draft && draft.sessionId === sessionId && !latest) {
            ws.send(encodeClientMessage({ v: 1, type: "seed_draft", turns: draft.turns }));
          }
          supportsSteer = !!msg.steer;
          transition("open");
          for (const [id, request] of pending) {
            if (request.steer && !supportsSteer) {
              pending.delete(id);
              listener.onEvent({ v: 1, type: "rejected", seq: 0, turnId: id, message: "连接已更换，请重连后再引导发送" });
            } else ws.send(request.frame);
          }
          heartbeat = setInterval(() => {
            if (Date.now() - lastSeen > 55000) ws.close();
            else if (ws.readyState === WebSocket.OPEN) ws.send("ping");
          }, 25000);
          return;
        }
        if (msg.seq <= latest) return;
        latest = msg.seq;
        if (draft && draft.sessionId === sessionId) seeds.delete(projectId);
        if ("turnId" in msg) pending.delete(msg.turnId);
        if (msg.type === "action_result") pending.delete(msg.actionId);
        if (msg.type === "comment_update") pending.delete(msg.commentId);
        listener.onEvent(msg);
      };
    } catch {
      transition("fail", "对话服务地址无效");
    }
  }

  void connect();
  return {
    send,
    get supportsSteer() { return supportsSteer; },
    claimAction,
    retry() {
      if (state !== "unavailable" && state !== "expired" && state !== "reconnecting") return;
      failures = 0;
      void connect();
    },
    close() {
      stopped = true;
      claim?.settle(false);
      clearTimeout(timer);
      clearInterval(heartbeat);
      socket?.close();
    },
  };
}
