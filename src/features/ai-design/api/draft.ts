import type { Design } from "@/lib/floor-plan/types";
import { isStairs } from "@/lib/floor-plan/stairs";
import { buildAiCatalog } from "../model/catalog";
import { planLayout } from "../model/apply";
import { checkBuiltDraft, checkDraft } from "../model/draft-validation";
import type { AiCatalogEntry } from "../types";
import { draftReferences } from "./draft-references";

export type DraftItem = Omit<AiCatalogEntry, "height"> & { height?: number };

export async function prepareDraftInput(files: File[], signal: AbortSignal): Promise<{
  images: string[]; notes: string[]; catalog: DraftItem[];
}> {
  signal.throwIfAborted();
  const { images, notes } = await draftReferences(files, signal);
  signal.throwIfAborted();
  if (images.length) notes.push("参考图识别结果为估算，请核对尺寸和门窗位置。");
  const catalog = buildAiCatalog({}).entries.filter(item => !isStairs(item));
  return { images, notes, catalog };
}

/** 只使用请求发出时的代号映射，尺寸、类型和颜色重新取自本机可信目录。 */
export function decodeDraft(result: unknown, items: DraftItem[]): { design: Design; notes: string[]; summary: string } {
  let raw = result;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); }
    catch { throw new Error("户型草稿未完整生成，请重新生成"); }
  }
  const catalog = buildAiCatalog({});
  catalog.byCode.clear();
  for (const item of items) {
    const entry = catalog.byId.get(item.catalogId);
    if (!entry || !/^F\d{1,4}$/.test(item.code) || catalog.byCode.has(item.code)) {
      throw new Error("家具目录已失效，请重新生成户型");
    }
    if (isStairs(entry)) continue;
    catalog.byCode.set(item.code, entry);
  }
  const spec = checkDraft(raw, catalog);
  const { design, notes: report } = planLayout(spec, catalog);
  checkBuiltDraft(design, spec.rooms.length, spec.openings.length);
  const notes = [...report.unresolved];
  if (report.adjusted.length) notes.push("已根据门窗和房间边界调整 " + report.adjusted.length + " 处家具摆放。");
  if (!design.furniture.length) notes.push("本次只生成户型结构，尚未布置家具。");
  if (!design.openings.some(o => o.kind === "window")) notes.push("本次未布置窗户，请核对采光与窗户位置。");
  const title = (raw as { summary?: unknown }).summary;
  const summary = typeof title === "string" && title.trim() ? title.trim().slice(0, 100) : "户型草稿";
  return { design, notes, summary: summary + "。共 " + design.rooms.length + " 个空间、" + design.furniture.length + " 件家具。" };
}
