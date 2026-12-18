import { continueContent, type Content, type CommentPayload, type ReplyQuote, type ServerMessage } from "./protocol";
export { CHAT_LIMITS } from "./protocol";

export type ChatMessage = {
  id: string;
  draft?: boolean;
  steerFrom?: string;
  model?: string;
  role: "user" | "assistant" | "tool" | "error" | "notice" | "proposal";
  text: string;
  images?: string[];
  comments?: CommentPayload[];
  quotes?: ReplyQuote[];
  status?: "running" | "succeeded" | "failed" | "cancelled";
  title?: string;
  retryable?: boolean;
};

type Proposal = Extract<ServerMessage, { type: "proposal" }>;
export type DraftResult = Extract<ServerMessage, { type: "draft_ready" }>;
export type Chat = { messages: ChatMessage[]; active: string | null; seq: number; proposal?: Proposal; draft?: DraftResult };
export const initialChat: Chat = { messages: [], active: null, seq: 0 };

/** 回放时只存关联 ID，重试时从旧到新还原被引导的要求，避免重复持久化大图。 */
export function retryContent(messages: ChatMessage[], user: ChatMessage, text = user.text): Content | null {
  const chain = [user];
  let previous = user.steerFrom;
  for (let i = messages.indexOf(user) - 1; previous && i >= 0; i--) {
    const item = messages[i];
    if (item.role !== "user" || item.id !== previous) continue;
    chain.unshift(item);
    previous = item.steerFrom;
  }
  if (previous) return null;
  let input: Content | null = null;
  for (const item of chain) {
    const content = { text: item === user ? text : item.text, comments: item.comments ?? [], images: item.images ?? [], quotes: item.quotes };
    input = input ? continueContent(input, content) : content;
    if (!input) return null;
  }
  return input;
}

export function prependHistory(chat: Chat, events: ServerMessage[]): Chat {
  const older = events.reduce(applyEvent, initialChat);
  const messages = older.messages.map(m => m.role === "proposal" && m.status === "running"
    ? { ...m, status: "cancelled" as const } : m);
  return { ...chat, messages: [...messages, ...chat.messages] };
}

export function applyEvent(chat: Chat, event: ServerMessage): Chat {
  if (event.type === "ready" || event.seq <= chat.seq) return chat;
  const next = { ...chat, seq: event.seq };
  const messages = chat.messages;
  const add = (m: ChatMessage) => { next.messages = [...messages, m]; };
  const update = (id: string, patch: Partial<ChatMessage>) => {
    next.messages = messages.map(m => m.id === id ? { ...m, ...patch } : m);
  };
  switch (event.type) {
    case "user_message":
      next.draft = undefined;
      if (chat.proposal) {
        update(chat.proposal.actionId, { status: "cancelled" });
        next.proposal = undefined;
      }
      next.messages = [...next.messages, {
        role: "user", id: event.turnId, model: event.model, draft: event.draft, steerFrom: event.steerFrom,
        text: event.text, comments: event.comments, images: event.images, quotes: event.quotes,
      }];
      break;
    case "turn_started":
      next.active = event.turnId;
      break;
    case "draft_ready":
      if (event.turnId === chat.active) {
        next.draft = event;
        add({ id: "plan-" + event.turnId, role: "tool", title: "户型草稿", status: "succeeded", text: "已生成草稿" });
      }
      break;
    case "generated_image":
      if (chat.active === event.turnId) add({ role: "assistant", id: "image-" + event.seq, text: "", images: [event.url] });
      break;
    case "assistant_delta": {
      if (event.turnId !== chat.active) break;
      const last = messages[messages.length - 1];
      if (last?.role === "assistant" && last.status === "running") {
        update(last.id, { text: last.text + event.delta });
      } else add({ role: "assistant", id: "reply-" + event.seq, status: "running", text: event.delta });
      break;
    }
    case "tool_started":
      add({ role: "tool", id: event.callId, title: event.title, status: "running", text: "" });
      break;
    case "tool_finished":
      update(event.callId, { status: event.status, text: event.summary ?? "" });
      break;
    case "proposal":
      next.proposal = event;
      add({ role: "proposal", id: event.actionId, text: event.text, status: "running" });
      break;
    case "action_result":
      if (chat.proposal?.actionId === event.actionId) {
        update(event.actionId, { status: event.approved ? "succeeded" : "cancelled", text: event.message });
        next.proposal = undefined;
      }
      break;
    case "turn_finished":
    case "turn_cancelled":
    case "turn_failed": {
      if (event.turnId === chat.active) {
        next.active = null;
        const status = event.type === "turn_finished" ? "succeeded" : event.type === "turn_failed" ? "failed" : "cancelled";
        next.messages = messages.map(m => m.status === "running" && m.role !== "proposal" ? { ...m, status } : m);
      }
      if (event.type === "turn_failed") next.messages = [...next.messages, {
        id: "error-" + event.turnId, role: "error", text: event.message, retryable: event.retryable,
      }];
      if (event.type === "turn_cancelled") next.messages = [...next.messages, {
        id: "stop-" + event.turnId, role: "notice", text: event.steered ? "已按新要求继续" : "已停止生成",
      }];
      break;
    }
    case "notice":
      add({ role: event.level === "error" ? "error" : "notice", id: "note-" + event.seq, text: event.message });
      break;
  }
  return next;
}
