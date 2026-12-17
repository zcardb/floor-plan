import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { parseAssistantSkill, SKILL_MAX_BYTES } from "../model/assistant-skill";
import { ASSISTANT_PRESETS } from "../model/assistant-presets";
import AssistantMarkdown from "../components/assistant-markdown";
import { ASSISTANT_LIMITS } from "../api/assistants";

const skill = (head: string, body = "## 要求\n给出建议") => `---\n${head}\n---\n${body}`;

describe("本地 SKILL.md 导入", () => {
  it("读取 UTF-8、CRLF 和多行描述，忽略工具权限与元数据，保留 Markdown 分隔线", () => {
    const source = skill("name: design-advisor\ndescription: >\n  软装\n  搭配\nallowed-tools: shell\nmetadata:\n  author: sample",
      "## 风格\n\n---\n\n以木质为主。");
    expect(parseAssistantSkill("\uFEFF" + source.replace(/\n/g, "\r\n"))).toEqual({
      name: "design-advisor", prompt: "软装 搭配\n\n## 风格\n\n---\n\n以木质为主。",
    });
  });

  it.each(["-bad", "bad-", "not--valid", "Upper", "a".repeat(65)])("拒绝无效名称 %s", name => {
    expect(() => parseAssistantSkill(skill(`name: ${name}\ndescription: 示例`))).toThrow(/name/);
  });

  it("拒绝残缺、重复键、YAML 别名、特殊标签与大文件", () => {
    expect(() => parseAssistantSkill("正文")).toThrow(/YAML/);
    expect(() => parseAssistantSkill(skill("name: abc"))).toThrow(/description/);
    expect(() => parseAssistantSkill(skill("name: abc\nname: other\ndescription: 示例"))).toThrow(/YAML/);
    expect(() => parseAssistantSkill(skill("name: &key abc\ndescription: *key"))).toThrow(/YAML/);
    expect(() => parseAssistantSkill(skill("name: abc\ndescription: !script 示例"))).toThrow(/YAML/);
    expect(() => parseAssistantSkill("大".repeat(SKILL_MAX_BYTES / 2))).toThrow(/64 KB/);
  });

  it("超过小助手字段上限时保留原文，交给编辑界面缩短", () => {
    const name = "a".repeat(64), body = "字".repeat(ASSISTANT_LIMITS.prompt + 1);
    expect(parseAssistantSkill(skill(`name: ${name}\ndescription: 示例`, body))).toEqual({ name, prompt: "示例\n\n" + body });
  });

  it("预览不发起外部请求、不执行 HTML，仍保留链接和图片的文字", () => {
    const html = renderToStaticMarkup(<AssistantMarkdown>
      {'[说明](https://example.test/docs) ![示意图](https://example.test/image) <img src="https://example.test/x" />'}
    </AssistantMarkdown>);
    expect(html).toContain("说明");
    expect(html).toContain("示意图");
    expect(html).not.toMatch(/<a |<img|example\.test/);
  });

  it("每个预设可直接复制为个人小助手", () => {
    for (const preset of ASSISTANT_PRESETS) {
      expect(preset.name.length).toBeLessThanOrEqual(ASSISTANT_LIMITS.name);
      expect(preset.prompt.length).toBeGreaterThan(0);
      expect(preset.prompt.length).toBeLessThanOrEqual(ASSISTANT_LIMITS.prompt);
    }
  });
});
