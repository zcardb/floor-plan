import { reconnectDelay } from "@/lib/state-machine";
import { connectionMachine, type ConnectionState, type ConnectionEvent } from "../model/connection";
import { encodeClientMessage, parseServerMessage, type ClientMessage, type ServerMessage } from "../model/protocol";
import { requestSessionTicket, type ChatSession } from "./session";

type Listener = {
  onSession?: (session: ChatSession) => void;
  onHistory?: (before: number, events: ServerMessage[]) => void;
  onState: (state: ConnectionState, reason: string) => void;
  onEvent: (event: ServerMessage) => void;
};

/** One instance per mounted project. Only the server's persisted acknowledgement clears the outbox. */
export function openChat(projectId: string, listener: Listener, sessionId?: string) {
  let stopped = false;
  let state = connectionMachine.initial;
  let latest = 0;
  let failures = 0;
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout>;
  let heartbeat: ReturnType<typeof setInterval>;
  let lastSeen = 0;
  const pending = new Map<string, string>();

  function transition(event: ConnectionEvent, reason = "") {
    const next = connectionMachine.step(state, event);
    if (!next.accepted || stopped) return;
    state = next.state;
    if (state === "expired" || state === "unavailable") pending.clear();
    listener.onState(state, reason);
  }

  function send(message: ClientMessage, key?: string) {
    if (state !== "online" || socket?.readyState !== WebSocket.OPEN) return false;
    const frame = encodeClientMessage(message);
    socket.send(frame);
    if (key) pending.set(key, frame);
    return true;
  }

  function disconnected() {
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
        ws.send(encodeClientMessage({ v: 1, type: "hello", projectId, lastSeq: latest }));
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
          failures = 0;
          transition("open");
          for (const frame of pending.values()) ws.send(frame);
          heartbeat = setInterval(() => {
            if (Date.now() - lastSeen > 55000) ws.close();
            else if (ws.readyState === WebSocket.OPEN) ws.send("ping");
          }, 25000);
          return;
        }
        if (msg.seq <= latest) return;
        latest = msg.seq;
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
    retry() {
      if (state !== "unavailable" && state !== "expired" && state !== "reconnecting") return;
      failures = 0;
      void connect();
    },
    close() {
      stopped = true;
      clearTimeout(timer);
      clearInterval(heartbeat);
      socket?.close();
    },
  };
}
