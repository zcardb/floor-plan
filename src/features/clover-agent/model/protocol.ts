/**
 * 浏览器 ↔ 克洛弗 Worker 的 WebSocket 消息协议（v1）。
 * 这里只做类型定义与边界校验（不依赖第三方库），传输与重连由 hooks 负责。
 */

export const PROTOCOL_VERSION = 1 as const;

export type CommentPayload = {
  id: string;
  number: number;
  /** 被评论部件的选择（furniture / room / wall / opening / separator / group）。 */
  target: { kind: string; id?: string; ids?: string[] };
  targetLabel: string;
  text: string;
  imageUrls: string[];
  /** 对象已不存在时仍把文字带给 Agent。 */
  orphaned?: boolean;
};

export type ClientMessage =
  | { v: typeof PROTOCOL_VERSION; type: "hello"; ticket: string; projectId: string; lastSeq: number }
  | { v: typeof PROTOCOL_VERSION; type: "user_message"; clientId: string; text: string; comments: CommentPayload[]; designRevision: number }
  | { v: typeof PROTOCOL_VERSION; type: "confirm_action"; actionId: string; approved: boolean }
  | { v: typeof PROTOCOL_VERSION; type: "resolve_comment"; commentId: string }
  | { v: typeof PROTOCOL_VERSION; type: "cancel"; turnId?: string };

export type ToolStatus = "running" | "succeeded" | "failed";

export type ServerMessage =
  | { v: typeof PROTOCOL_VERSION; type: "ready"; sessionId: string; seq: number }
  | { v: typeof PROTOCOL_VERSION; type: "turn_started"; turnId: string; seq: number }
  | { v: typeof PROTOCOL_VERSION; type: "assistant_delta"; turnId: string; seq: number; delta: string }
  | { v: typeof PROTOCOL_VERSION; type: "tool_started"; turnId: string; seq: number; callId: string; name: string; title: string }
  | { v: typeof PROTOCOL_VERSION; type: "tool_finished"; turnId: string; seq: number; callId: string; status: ToolStatus; summary?: string; sources?: { title: string; url: string }[] }
  | { v: typeof PROTOCOL_VERSION; type: "turn_finished"; turnId: string; seq: number }
  | { v: typeof PROTOCOL_VERSION; type: "turn_failed"; turnId: string; seq: number; message: string; retryable?: boolean }
  | { v: typeof PROTOCOL_VERSION; type: "comment_update"; seq: number; commentId: string; status: "sent" | "working" | "resolved" }
  | { v: typeof PROTOCOL_VERSION; type: "notice"; seq: number; level: "info" | "warning" | "error"; message: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** 解析并校验来自服务端的消息；格式不符或版本不符返回 null（调用方忽略该帧）。 */
export function parseServerMessage(raw: string): ServerMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || value.v !== PROTOCOL_VERSION || !isString(value.type)) return null;
  if (!isFiniteNumber(value.seq)) return null;
  const { type, seq } = value;
  const turn = () => isString(value.turnId);
  switch (type) {
    case "ready":
      return isString(value.sessionId) ? { v: PROTOCOL_VERSION, type, sessionId: value.sessionId, seq } : null;
    case "turn_started":
      return turn() ? { v: PROTOCOL_VERSION, type, turnId: value.turnId as string, seq } : null;
    case "assistant_delta":
      return turn() && isString(value.delta)
        ? { v: PROTOCOL_VERSION, type, turnId: value.turnId as string, seq, delta: value.delta }
        : null;
    case "tool_started":
      return turn() && isString(value.callId) && isString(value.name) && isString(value.title)
        ? { v: PROTOCOL_VERSION, type, turnId: value.turnId as string, seq, callId: value.callId, name: value.name, title: value.title }
        : null;
    case "tool_finished": {
      if (!turn() || !isString(value.callId)) return null;
      if (value.status !== "running" && value.status !== "succeeded" && value.status !== "failed") return null;
      const sources = Array.isArray(value.sources)
        ? value.sources.filter((s): s is { title: string; url: string } => isRecord(s) && isString(s.title) && isString(s.url))
        : undefined;
      return {
        v: PROTOCOL_VERSION, type, turnId: value.turnId as string, seq, callId: value.callId, status: value.status,
        ...(isString(value.summary) ? { summary: value.summary } : {}),
        ...(sources ? { sources } : {}),
      };
    }
    case "turn_finished":
      return turn() ? { v: PROTOCOL_VERSION, type, turnId: value.turnId as string, seq } : null;
    case "turn_failed":
      return turn() && isString(value.message)
        ? { v: PROTOCOL_VERSION, type, turnId: value.turnId as string, seq, message: value.message, ...(value.retryable === true ? { retryable: true } : {}) }
        : null;
    case "comment_update":
      if (!isString(value.commentId)) return null;
      if (value.status !== "sent" && value.status !== "working" && value.status !== "resolved") return null;
      return { v: PROTOCOL_VERSION, type, seq, commentId: value.commentId, status: value.status };
    case "notice":
      if (!isString(value.message)) return null;
      if (value.level !== "info" && value.level !== "warning" && value.level !== "error") return null;
      return { v: PROTOCOL_VERSION, type, seq, level: value.level, message: value.message };
    default:
      return null;
  }
}

export function encodeClientMessage(message: ClientMessage): string {
  return JSON.stringify(message);
}
