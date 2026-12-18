/**
 * 浏览器 ↔ 克洛弗 Worker 的 WebSocket 消息协议（v1）。
 * 这里只做类型定义与边界校验（不依赖第三方库），传输与重连由 hooks 负责。
 */

import { parseDesignEdits, type DesignEdit } from "./design-edits";

export const PROTOCOL_VERSION = 1 as const;
export const CHAT_LIMITS = { maxTextLength: 8000, maxImages: 6, maxComments: 20, maxImageChars: 240000 } as const;

export type CommentPayload = {
  id: string;
  number: number;
  /** 被评论部件的选择（furniture / room / wall / opening / separator / group）。 */
  target: { kind: "furniture" | "room" | "wall" | "opening" | "separator"; id: string }
    | { kind: "group"; ids: string[] };
  targetLabel: string;
  text: string;
  imageUrls: string[];
  /** 对象已不存在时仍把文字带给 Agent。 */
  orphaned?: boolean;
};

export type ReplyQuote = { id: string; messageId: string; text: string; comment: string };
export type Content = { text: string; comments: CommentPayload[]; images: string[]; quotes?: ReplyQuote[] };

export type MessageContext = {
  assistant?: { name: string; prompt: string };
  knowledge?: { source: string; title: string; snippet: string }[];
};
export type DraftTurn = { role: "user" | "assistant"; text: string };
export type SteerTarget = { turnId: string; actionId?: string; feedback?: string };
export type DraftItem = {
  code: string; catalogId: string; name: string; type: string; category: string;
  w: number; d: number; height?: number;
};

export type ClientMessage =
  | { v: 1; type: "hello"; projectId: string; lastSeq: number }
  | { v: 1; type: "seed_draft"; turns: DraftTurn[] }
  | ({ v: 1; type: "user_message"; clientId: string; text: string; comments: CommentPayload[]; images?: string[]; quotes?: ReplyQuote[]; designRevision: number; snapshot?: unknown; model?: string; draft?: { catalog: DraftItem[] }; steer?: SteerTarget } & MessageContext)
  | { v: 1; type: "history"; before: number }
  | { v: 1; type: "claim_action"; actionId: string; claimId: string }
  | { v: 1; type: "confirm_action"; actionId: string; claimId?: string; approved: boolean; message: string }
  | { v: typeof PROTOCOL_VERSION; type: "resolve_comment"; commentId: string }
  | { v: typeof PROTOCOL_VERSION; type: "cancel"; turnId?: string };

export type ToolStatus = "running" | "succeeded" | "failed";

export type ServerMessage =
  | { v: 1; type: "claim_result"; seq: 0; actionId: string; claimId: string; granted: boolean }
  | { v: 1; type: "rejected"; turnId: string; message: string; seq: 0 }
  | ({ v: 1; type: "user_message"; turnId: string; seq: number; model?: string; draft?: boolean; steerFrom?: string } & Content)
  | { v: 1; type: "draft_ready"; turnId: string; seq: number; designRevision: number; result: unknown; catalogIds?: Record<string, string> }
  | { v: 1; type: "history_end"; seq: 0; before: number }
  | { v: 1; type: "generated_image"; turnId: string; seq: number; url: string }
  | { v: 1; type: "proposal"; turnId: string; actionId: string; designRevision: number; edits: DesignEdit[]; text: string; seq: number }
  | { v: 1; type: "action_result"; actionId: string; approved: boolean; message: string; seq: number }
  | { v: 1; type: "turn_cancelled"; turnId: string; seq: number; steered?: boolean }
  | { v: typeof PROTOCOL_VERSION; type: "ready"; sessionId: string; seq: number; steer?: boolean }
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
const id = (x: unknown) => isString(x) && x.length > 0 && x.length <= 100;
const images = (x: unknown): x is string[] => Array.isArray(x) && x.length <= CHAT_LIMITS.maxImages &&
  x.every(s => isString(s) && s.length <= CHAT_LIMITS.maxImageChars && /^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(s));

export function validContent(x: unknown): x is Content {
  if (!isRecord(x) || !isString(x.text) || x.text.length > CHAT_LIMITS.maxTextLength ||
    !images(x.images) || !Array.isArray(x.comments) || x.comments.length > CHAT_LIMITS.maxComments) return false;
  const quotes = x.quotes ?? [];
  if (!Array.isArray(quotes) || quotes.length > 10 || !quotes.every(q =>
    isRecord(q) && id(q.id) && id(q.messageId) && isString(q.text) && q.text.trim() && q.text.length <= 2000 &&
    isString(q.comment) && q.comment.length <= 1000)) return false;
  let count = x.images.length;
  for (const c of x.comments) {
    if (!isRecord(c) || !id(c.id) || !isFiniteNumber(c.number) || !Number.isSafeInteger(c.number) || c.number < 1 ||
      !isString(c.text) || c.text.length > 2000 || !isString(c.targetLabel) || c.targetLabel.length > 200 ||
      !isRecord(c.target) || !images(c.imageUrls)) return false;
    count += c.imageUrls.length;
    const t = c.target;
    if (t.kind === "group") {
      if (!Array.isArray(t.ids) || !t.ids.length || t.ids.length > 200 || !t.ids.every(id)) return false;
    } else if (!isString(t.kind) || !["furniture","room","wall","opening","separator"].includes(t.kind) || !id(t.id)) return false;
  }
  return count <= CHAT_LIMITS.maxImages && !!(x.text.trim() || count || x.comments.length || quotes.length);
}

/** 生成时接续和失败后重试使用相同的上下文；不静默丢弃超限的图片、引用或批注。 */
export function continueContent(previous: Content, next: Content): Content | null {
  const combined = {
    text: previous.text + "\n补充要求（与原要求冲突时以本次为准）：" + next.text,
    comments: [...previous.comments, ...next.comments],
    quotes: [...(previous.quotes ?? []), ...(next.quotes ?? [])],
    images: [...previous.images, ...next.images],
  };
  return validContent(combined) ? combined : null;
}

/** 解析并校验来自服务端的消息；格式不符或版本不符返回 null（调用方忽略该帧）。 */
export function parseServerMessage(raw: string): ServerMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || value.v !== PROTOCOL_VERSION || !isString(value.type)) return null;
  if (!isFiniteNumber(value.seq) || !Number.isSafeInteger(value.seq) || value.seq < 0) return null;
  const { type, seq } = value;
  const turn = () => isString(value.turnId);
  switch (type) {
    case "claim_result":
      return seq === 0 && id(value.actionId) && id(value.claimId) && typeof value.granted === "boolean"
        ? { v: 1, type, seq, actionId: value.actionId as string, claimId: value.claimId as string, granted: value.granted } : null;
    case "generated_image":
      return isString(value.turnId) && isString(value.url) && /^https:\/\//i.test(value.url)
        ? { v: 1, type, seq, turnId: value.turnId, url: value.url } : null;
    case "history_end":
      return seq === 0 && isFiniteNumber(value.before) && Number.isSafeInteger(value.before) && value.before >= 0
        ? { v: 1, type, seq, before: value.before } : null;
    case "rejected":
      return seq === 0 && isString(value.turnId) && isString(value.message)
        ? { v: 1, type, seq, turnId: value.turnId, message: value.message } : null;
    case "user_message": {
      const turnId = value.turnId;
      const draft = value.draft === true;
      const steerFrom = isString(value.steerFrom) && id(value.steerFrom) ? value.steerFrom : undefined;
      const model = isString(value.model) ? value.model : undefined;
      return isString(turnId) && validContent(value)
        ? { v: 1, type, seq, turnId, model, text: value.text, comments: value.comments, images: value.images, quotes: value.quotes,
            ...(draft ? { draft: true } : {}), ...(steerFrom ? { steerFrom } : {}) } : null;
    }
    case "draft_ready":
      return isString(value.turnId) && isFiniteNumber(value.designRevision) && isRecord(value.result)
        ? { v: 1, type, seq, turnId: value.turnId, designRevision: value.designRevision, result: value.result,
            ...(isRecord(value.catalogIds) && Object.values(value.catalogIds).every(isString)
              ? { catalogIds: value.catalogIds as Record<string, string> } : {}) } : null;
    case "proposal": {
      const edits = parseDesignEdits(value.edits);
      return edits && isString(value.turnId) && isString(value.actionId) && isString(value.text) && isFiniteNumber(value.designRevision)
        ? { v: 1, type, seq, turnId: value.turnId, actionId: value.actionId, edits, designRevision: value.designRevision, text: value.text } : null;
    }
    case "action_result":
      return isString(value.actionId) && isString(value.message) && typeof value.approved === "boolean"
        ? { v: 1, type, seq, actionId: value.actionId, approved: value.approved, message: value.message } : null;
    case "turn_cancelled":
      return isString(value.turnId) ? { v: 1, type, seq, turnId: value.turnId, ...(value.steered === true ? { steered: true } : {}) } : null;
    case "ready":
      return isString(value.sessionId) ? { v: PROTOCOL_VERSION, type, sessionId: value.sessionId, seq,
        ...(value.steer === true ? { steer: true } : {}) } : null;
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
