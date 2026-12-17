import { lazy } from "react";

export const KnowledgeManager = lazy(() => import("./components/knowledge-manager").then(m => ({ default: m.KnowledgeManager })));
export { retrieveKnowledge } from "./api/retrieve";
export type { CatalogContext } from "./model/catalog";
export type { KnowledgeHit } from "./types";
