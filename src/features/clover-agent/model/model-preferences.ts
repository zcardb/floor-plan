import { findChatModel, IMAGE_MODEL } from "./models";

export const DEFAULT_CHAT_MODEL = "google/gemini-3.8-flash";
const STORAGE_KEY = "studio-chat-model";

export function readChatModel(): string {
  try {
    const model = findChatModel(localStorage.getItem(STORAGE_KEY));
    if (model && model.id !== IMAGE_MODEL) return model.id;
  } catch { /* 浏览器可能禁用本地存储。 */ }
  return DEFAULT_CHAT_MODEL;
}

/** 只有对话模型跨页面、项目和会话记忆；文生图是当前会话的临时选择。 */
export function rememberChatModel(id: string): void {
  if (id === IMAGE_MODEL || !findChatModel(id)) return;
  try { localStorage.setItem(STORAGE_KEY, id); } catch { /* 当前会话仍可切换。 */ }
}
