import { parseDocument } from "yaml";

export const SKILL_MAX_BYTES = 64 * 1024;

/** 只导入本地文本；工具许可、脚本、资源路径和其它元数据均不作为助手配置。 */
export function parseAssistantSkill(value: string) {
  if (value.length > SKILL_MAX_BYTES || new TextEncoder().encode(value).length > SKILL_MAX_BYTES) {
    throw new Error("SKILL.md 不能超过 64 KB");
  }
  if (value.includes("\0")) throw new Error("请使用 UTF-8 编码的 SKILL.md 文本");
  const lines = value.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  const end = lines.findIndex((line, i) => i > 0 && line.trimEnd() === "---");
  if (lines[0]?.trimEnd() !== "---" || end < 2) throw new Error("请在文件开头用两行 --- 包围 YAML 信息");
  let metadata: unknown;
  try {
    const document = parseDocument(lines.slice(1, end).join("\n"), {
      schema: "core", strict: true, uniqueKeys: true, resolveKnownTags: false,
    });
    if (document.errors.length || document.warnings.length) throw new Error();
    metadata = document.toJS({ maxAliasCount: 0 });
  } catch {
    throw new Error("YAML 格式有误，或包含不支持的标签、别名");
  }
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) throw new Error("YAML 信息应包含 name 和 description");
  const { name, description } = metadata as Record<string, unknown>;
  if (typeof name !== "string" || name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    throw new Error("name 须为 1 至 64 位小写字母或数字，单词之间可用连字符分隔");
  }
  if (typeof description !== "string" || !description.trim() || description.length > 1024) {
    throw new Error("description 须为 1 至 1024 个字符");
  }
  const instructions = lines.slice(end + 1).join("\n").trim();
  return { name, prompt: [description.trim(), instructions].filter(Boolean).join("\n\n") };
}
