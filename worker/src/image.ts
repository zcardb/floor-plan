import { IMAGE_MODEL } from "../../src/features/clover-agent/model/models";
import { relayHeaders, type ModelEnv } from "./model";

/** Only the Worker can ask for a task status. Never expose a provider task id to the client. */
export async function renderImage(env: ModelEnv, sessionId: string, prompt: string, signal: AbortSignal) {
  if (!env.CLOVER_GATEWAY_KEY) throw new Error("missing relay");
  const call = async (input: { prompt: string } | { taskId: string }) => {
    const body = JSON.stringify({ model: IMAGE_MODEL, ...input });
    const response = await fetch(env.CLOVER_RELAY_URL, {
      method: "POST", signal, redirect: "manual", body,
      headers: {
        "Content-Type": "application/json", "X-Session-ID": sessionId,
        Authorization: "Bearer " + env.CLOVER_GATEWAY_KEY, apikey: env.CLOVER_GATEWAY_KEY!,
        ...await relayHeaders(env.CLOVER_TICKET_SECRET, sessionId, body),
      },
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return response.json<{ taskId?: string; url?: string }>();
  };
  const { taskId } = await call({ prompt });
  if (!taskId) throw new Error("missing task");
  for (;;) {
    signal.throwIfAborted();
    await new Promise(resolve => setTimeout(resolve, 2500));
    signal.throwIfAborted();
    const { url } = await call({ taskId });
    if (url && new URL(url).protocol === "https:") return url;
  }
}
