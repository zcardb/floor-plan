import { FunctionsHttpError } from "@supabase/supabase-js";
import { backend } from "@/lib/backend";

/** Enter Cloud 后端函数：校验登录用户与项目归属，返回短时、单次使用的 Worker 连接票据。 */
export const CLOVER_SESSION_FUNCTION = "clover-agent-session";

export type SessionOutcome =
  | { kind: "ticket"; url: string; ticket: string; expiresAt?: string }
  | { kind: "unauthorized"; message: string }
  | { kind: "unavailable"; message: string };

/**
 * 向 Enter Cloud 换取连接票据。
 * 后端函数尚未部署、网络失败或返回格式不符时都归为 unavailable，由界面如实显示「服务未接入」。
 */
export async function requestSessionTicket(projectId: string): Promise<SessionOutcome> {
  try {
    const supabase = await backend();
    const { data, error } = await supabase.functions.invoke(CLOVER_SESSION_FUNCTION, { body: { projectId } });
    if (error) {
      if (error instanceof FunctionsHttpError) {
        const status = (error.context as Response | undefined)?.status;
        if (status === 401 || status === 403) return { kind: "unauthorized", message: "登录已过期，请重新登录" };
      }
      return { kind: "unavailable", message: "对话服务尚未接入" };
    }
    const result = data as { url?: unknown; ticket?: unknown; expiresAt?: unknown } | null;
    if (!result || typeof result.url !== "string" || typeof result.ticket !== "string") {
      return { kind: "unavailable", message: "对话服务尚未接入" };
    }
    return {
      kind: "ticket",
      url: result.url,
      ticket: result.ticket,
      ...(typeof result.expiresAt === "string" ? { expiresAt: result.expiresAt } : {}),
    };
  } catch {
    return { kind: "unavailable", message: "对话服务尚未接入" };
  }
}
