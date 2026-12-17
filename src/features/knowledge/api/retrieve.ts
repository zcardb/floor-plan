import { knowledgeRpc } from "./knowledge";
import type { CatalogContext } from "../model/catalog";
import type { KnowledgeHit } from "../types";

type Row = Pick<KnowledgeHit, "id" | "title" | "snippet" | "score"> & { tags: string[] };

export async function retrieveKnowledge(question: string, context?: CatalogContext, signal?: AbortSignal): Promise<KnowledgeHit[]> {
  const query = question.trim().slice(0, 2000);
  if (!query) return [];
  const [rows, catalog] = await Promise.all([
    knowledgeRpc("interior_knowledge_search", { p_query: query, p_limit: 6 }, signal),
    context ? import("../model/search").then(({ searchCatalog }) => searchCatalog(context, query)) : [],
  ]);
  if (!Array.isArray(rows)) throw new Error("检索结果格式有误");
  const personal = (rows as Row[]).map(({ tags, ...doc }): KnowledgeHit => ({ ...doc, keywords: tags, source: "knowledge" }));
  // 独立排序的两组不能直接比较分数。保留两边的首批证据，避免同款目录淹没个人规则。
  const first = Math.max(3, 6 - catalog.length);
  return [...personal.slice(0, first), ...catalog].slice(0, 6);
}
