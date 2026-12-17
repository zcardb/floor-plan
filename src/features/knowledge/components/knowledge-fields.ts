import type { KnowledgeInput, KnowledgeKind } from "../types";

export const kinds: Record<KnowledgeKind, string> = {
  standard: "设计规范",
  pricing: "报价说明",
  preference: "设计偏好",
  other: "其他",
};

export const limits = { title: 80, body: 20000, tags: 10, tag: 24, entries: 200 } as const;

export function parseTags(text: string) {
  return [...new Set(text.split(/[,，、;；\n]/).map(t => t.trim()).filter(Boolean))];
}

// 与数据库按 Unicode 字符计数的规则一致，避免将一个扩展区汉字计作两个字。
export const characterCount = (text: string) => Array.from(text).length;

export function fieldProblem({ title, body, tags }: KnowledgeInput) {
  if (characterCount(title.trim()) > limits.title) return "标题最多 80 字";
  if (characterCount(body) > limits.body) return "正文最多 20,000 字";
  if (tags.length > limits.tags) return "最多添加 10 个标签";
  if (tags.some(tag => characterCount(tag) > limits.tag)) return "每个标签最多 24 字";
  if (!title.trim()) return "请填写标题";
  if (!body.trim()) return "请填写正文";
  return "";
}

export async function readKnowledgeFile(file: File) {
  if (!/\.(md|txt)$/i.test(file.name)) throw new Error("仅支持 Markdown (.md) 和文本 (.txt) 文件");
  // UTF-8 一个字符最多四字节，额外预留 BOM。解析前拦住大文件。
  if (file.size > limits.body * 4 + 3) throw new Error("文件太大，正文最多 20,000 字");
  const bytes = await file.arrayBuffer();
  let body: string;
  try {
    body = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\r\n?/g, "\n");
  } catch {
    throw new Error("文件编码不正确，请使用 UTF-8 文本");
  }
  if (body.includes("\0")) throw new Error("文件包含无法读取的二进制内容");
  if (!body.trim()) throw new Error("文件内容为空");
  return { title: file.name.replace(/\.(md|txt)$/i, "").trim(), body };
}
