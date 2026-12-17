export type KnowledgeKind = "standard" | "pricing" | "preference" | "other";

export interface KnowledgeInput {
  title: string;
  body: string;
  kind: KnowledgeKind;
  tags: string[];
  enabled: boolean;
  id?: string;
  revision?: number;
}

export interface KnowledgeEntry extends KnowledgeInput {
  id: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeHit {
  id: string;
  title: string;
  source: "knowledge" | "furniture" | "material" | "style" | "budget";
  snippet: string;
  keywords?: string[];
  score?: number;
}
