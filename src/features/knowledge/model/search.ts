import MiniSearch from "minisearch";
import { catalogDocuments, type CatalogContext } from "./catalog";

function tokenize(text: string) {
  const tokens = new Set<string>();
  for (const word of text.toLowerCase().match(/[\p{Script=Han}]+|[a-z0-9]+/gu) ?? []) {
    if (word.length < 2) continue;
    if (/^[a-z0-9]/.test(word)) tokens.add(word);
    else for (let i = 1; i < word.length; i++) tokens.add(word.slice(i - 1, i + 1));
  }
  return [...tokens];
}

function build(context: CatalogContext) {
  const docs = catalogDocuments(context);
  const index = new MiniSearch({ fields: ["title", "tags"], tokenize });
  index.addAll(docs.map(({ title, keywords }, id) => ({ id, title, tags: keywords?.join(" ") ?? "" })));
  return { index, docs, context };
}

const cache = new WeakMap<CatalogContext["design"], ReturnType<typeof build>>();

export function searchCatalog(context: CatalogContext, query: string) {
  let data = cache.get(context.design);
  if (!data || data.context.library !== context.library || data.context.defaults !== context.defaults ||
      data.context.catalogOnly !== context.catalogOnly) {
    data = build(context);
    cache.set(context.design, data);
  }
  const { docs, index } = data;
  const results = index.search(query, { boost: { title: 3 } });
  const titles = new Set<string>();
  const top = [];
  for (const result of results) {
    const doc = docs[result.id];
    if (titles.has(doc.title)) continue;
    if (result.score < results[0].score * 0.15) break;
    titles.add(doc.title);
    top.push({ ...doc, score: result.score });
    if (top.length === 6) break;
  }
  return top;
}
