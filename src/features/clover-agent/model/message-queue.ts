import type { Design } from "@/lib/floor-plan/types";
import { validContent, type Content, type MessageContext } from "./protocol";

export const QUEUE_LIMIT = 10;
export interface QueuedTurn {
  id: string;
  model: string;
  payload: Content;
  opening?: { draft: boolean; files: File[]; revision: number };
  /** 捕获入队时的小助手与知识开关；户型参数由出队时的工作台提供。 */
  prepareMessage?: (query: string, design: Design, signal: AbortSignal) => Promise<MessageContext>;
}

interface QueueState {
  items: QueuedTurn[];
  paused: boolean;
  /** 已发送但尚未结束的前一轮。切换会话后仍需识别该轮的失败回放。 */
  predecessor?: string;
}

export interface QueueControls extends QueueState {
  submitting: string | null;
  awaitingDecision: boolean;
  setPaused: (paused: boolean) => void;
  steer: (id: string) => void;
  steerDisabled?: string;
  edit: (id: string, text: string) => boolean;
  move: (id: string, direction: -1 | 1) => void;
  remove: (id: string) => void;
}

/** 非空队列与暂停状态按账号、项目、会话区分，不落盘、不跨标签页。 */
const waiting = new Map<string, QueueState>();

export function messageQueue(scope: string) {
  let state: QueueState = waiting.get(scope) ?? { items: [], paused: false };
  const listeners = new Set<() => void>();
  const commit = (next: QueueState) => {
    state = next.items.length || next.paused ? next : { items: [], paused: false };
    if (state.items.length || state.paused) waiting.set(scope, state);
    else waiting.delete(scope);
    listeners.forEach(listener => listener());
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    read: () => state,
    start(item: QueuedTurn) {
      if (state.items.some(t => t.opening)) return;
      commit({ ...state, items: [item, ...state.items], predecessor: item.id });
    },
    enqueue(item: QueuedTurn, predecessor?: string) {
      if (state.items.filter(t => !t.opening).length >= QUEUE_LIMIT || state.items.some(existing => existing.id === item.id)) return false;
      commit({ ...state, items: [...state.items, item], predecessor: state.predecessor ?? predecessor });
      return true;
    },
    acknowledge(id: string) {
      // Steer can acknowledge a non-head item. Leave the ordering untouched until this receipt.
      if (state.items.some(item => item.id === id)) {
        commit({ ...state, predecessor: id, items: state.items.filter(item => item.id !== id) });
      }
    },
    finish(id: string, failed: boolean) {
      if (state.predecessor === id) commit({ ...state, predecessor: undefined, paused: failed || state.paused });
    },
    setPaused(paused: boolean) {
      if (paused !== state.paused) commit({ ...state, paused });
    },
    edit(id: string, text: string) {
      const item = state.items.find(entry => entry.id === id);
      if (!item || item.opening) return false;
      const payload = { ...item.payload, text: text.trim() };
      if (!validContent(payload)) return false;
      commit({ ...state, items: state.items.map(entry => entry === item ? { ...entry, payload } : entry) });
      return true;
    },
    move(id: string, direction: -1 | 1, sending?: string) {
      const items = state.items.slice();
      const from = items.findIndex(entry => entry.id === id);
      const to = from + direction;
      if (![items[from], items[to]].every(entry => entry && !entry.opening && entry.id !== sending)) return;
      [items[from], items[to]] = [items[to], items[from]];
      commit({ ...state, items });
    },
    remove(id: string) {
      const item = state.items.find(entry => entry.id === id);
      if (item) commit({ ...state, paused: state.paused && state.items.length > 1, items: state.items.filter(entry => entry.id !== id) });
      return item;
    },
  };
}

/** 只在轮到这条消息时生成查询文本，不在排队项中保存知识库或户型快照。 */
export function messageQuery(payload: Content) {
  const { text, comments, quotes = [] } = payload;
  return [text, ...comments.map(c => c.targetLabel + " " + c.text), ...quotes.map(q => q.comment + " " + q.text)]
    .join("\n").trim().slice(0, 2000);
}

export function queuedSummary({ payload }: QueuedTurn) {
  return payload.text.trim() || payload.comments[0]?.text.trim() || payload.quotes?.[0]?.comment.trim() ||
    payload.quotes?.[0]?.text || (payload.comments.length ? `${payload.comments.length} 条评论` : `${payload.images.length} 张图片`);
}
