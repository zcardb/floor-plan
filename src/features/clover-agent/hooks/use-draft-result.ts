import { useEffect, useRef, useState } from "react";
import { loadPlanDraft } from "@/features/ai-design";
import type { Design } from "@/lib/floor-plan/types";
import type { DraftResult } from "../model/chat";
import type { CloverAgentOptions } from "./use-clover-agent";

type Decoded = {
  event: DraftResult;
  summary: string;
  error?: boolean;
  alternative?: Design;
};

/** Hold the next queued turn until the canvas has accepted the actual geometry. */
export function useDraftResult(
  event: DraftResult | undefined, options: CloverAgentOptions, currentTurn: string, pause: (value: boolean) => void,
) {
  const [resolved, setResolved] = useState<Decoded>();
  const install = useRef(options.installDraft);
  install.current = options.installDraft;
  const pending = currentTurn === event?.turnId ||
    options.design.templateId === "draft-empty" || options.design.templateId === "draft-local";
  useEffect(() => {
    if (!event || !pending || resolved?.event === event) return;
    const controller = new AbortController();
    const decode = async () => {
      const { prepareDraftInput, decodeDraft } = await loadPlanDraft();
      const { catalog } = await prepareDraftInput([], controller.signal);
      // A replay can happen after a catalog update. Never interpret an old F-code
      // as another product just because its index changed.
      const codes = event.catalogIds && new Map(Object.entries(event.catalogIds).map(([code, id]) => [id, code]));
      const original = codes ? catalog.flatMap(item => {
        const code = codes.get(item.catalogId);
        return code ? [{ ...item, code }] : [];
      }) : catalog;
      if (controller.signal.aborted) return;
      const { design, notes, summary } = decodeDraft(event.result, original);
      const applied = install.current?.(design, event.designRevision);
      setResolved({
        event, alternative: applied ? undefined : design,
        summary: [summary, ...notes].join("\n"),
      });
    };
    void decode().catch(error => {
      if (controller.signal.aborted) return;
      pause(true);
      setResolved({
        event, error: true, summary: error instanceof Error && /[\u4e00-\u9fa5]/.test(error.message)
          ? error.message : "户型未通过检查，请调整要求后重试。",
      });
    });
    return () => controller.abort();
  }, [event, pending, pause, resolved]);

  const result = event && resolved?.event === event ? resolved : undefined;
  return {
    result, resolving: !!event && pending && !result,
    replacement: result?.alternative ? {
      design: result.alternative,
      dismiss: () => setResolved({ ...result, alternative: undefined }),
    } : undefined,
  };
}
