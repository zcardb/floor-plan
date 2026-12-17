import { backend, readPage, type Database } from "@/lib/backend";
import type { PageRequest } from "@/lib/paging";
import type { KnowledgeEntry, KnowledgeInput, KnowledgeKind } from "../types";

export function knowledgePage(request: PageRequest, filter: { query?: string; kind?: KnowledgeKind | "all" }) {
  return readPage<KnowledgeEntry>("interior_knowledge_page", {
    p_kind: filter.kind ?? "all", p_query: filter.query?.trim() ?? "",
  }, request);
}

type Functions = Database["public"]["Functions"];
type Name = Extract<keyof Functions, `interior_knowledge_${string}`>;

export async function knowledgeRpc<N extends Name>(name: N, args: Functions[N]["Args"], signal?: AbortSignal) {
  const request = (await backend()).rpc(name, args);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error) throw new Error(error.code === "23505" ? "已有同名条目，请修改标题" : error.message);
  return data;
}

export function saveKnowledge(input: KnowledgeInput) {
  return knowledgeRpc("interior_knowledge_save", {
    p_title: input.title.trim(), p_body: input.body.trim(), p_kind: input.kind,
    p_tags: input.tags, p_enabled: input.enabled, p_id: input.id, p_revision: input.revision,
  }) as unknown as Promise<KnowledgeEntry>;
}

export async function deleteKnowledge(entry: KnowledgeEntry) {
  await knowledgeRpc("interior_knowledge_delete", { p_id: entry.id, p_revision: entry.revision });
}
