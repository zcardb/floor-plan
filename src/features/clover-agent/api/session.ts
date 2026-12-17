import { FunctionsHttpError } from "@supabase/supabase-js";
import { backend } from "@/lib/backend";
import type { PageRequest, PageResult } from "@/lib/paging";

/** Enter Cloud 后端函数：校验登录用户与项目归属，返回短时、单次使用的 Worker 连接票据。 */
export const CLOVER_SESSION_FUNCTION = "clover-agent-session";

export type ChatSession = { id: string; title: string };
export type SessionOutcome =
  | { kind: "ticket"; url: string; ticket: string; session: ChatSession; expiresAt?: string }
  | { kind: "unauthorized"; message: string }
  | { kind: "unavailable"; message: string; transient?: boolean };

async function invoke(body: Record<string, unknown>) {
  const supabase = await backend();
  return supabase.functions.invoke(CLOVER_SESSION_FUNCTION, { body, signal: AbortSignal.timeout(15000) });
}

export async function sessionPage(projectId: string, request: PageRequest, query = ""): Promise<PageResult<ChatSession>> {
  const { data, error } = await invoke({ projectId, action: "list", query, ...request });
  if (error || !Array.isArray(data?.list) || !data.pagination) throw new Error("未能加载会话");
  return data;
}

export async function saveSession(projectId: string, title: string, sessionId?: string): Promise<ChatSession> {
  const { data, error } = await invoke({ projectId, action: sessionId ? "rename" : "create", sessionId, title });
  if (error || typeof data?.id !== "string" || typeof data.title !== "string") throw new Error("未能保存会话");
  return data;
}

export async function requestSessionTicket(projectId: string, sessionId?: string): Promise<SessionOutcome> {
  try {
    const { data, error } = await invoke({ projectId, sessionId });
    if (error) {
      if (error instanceof FunctionsHttpError) {
        const status = (error.context as Response | undefined)?.status;
        if (status === 401) return { kind: "unauthorized", message: "登录已过期，请重新登录" };
        if (status === 403) return { kind: "unavailable", message: "项目不存在或无权访问" };
        if (status === 400) return { kind: "unavailable", message: "请先将项目保存到云端" };
        if (status === 404 || status === 503) return { kind: "unavailable", message: "对话服务暂不可用" };
      }
      return { kind: "unavailable", message: "网络连接失败", transient: true };
    }
    const result = data;
    if (!result || typeof result.url !== "string" || typeof result.ticket !== "string" ||
      typeof result.sessionId !== "string" || typeof result.title !== "string" ||
      (sessionId && result.sessionId !== sessionId)) {
      return { kind: "unavailable", message: "对话服务尚未接入" };
    }
    return {
      kind: "ticket",
      url: result.url,
      ticket: result.ticket,
      session: { id: result.sessionId, title: result.title },
      ...(typeof result.expiresAt === "string" ? { expiresAt: result.expiresAt } : {}),
    };
  } catch {
    return { kind: "unavailable", message: "网络连接失败", transient: true };
  }
}
