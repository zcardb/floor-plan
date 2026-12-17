import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pagedListFake } from "@/hooks/use-paged-list.testing";
import { KnowledgeManager } from "../components/knowledge-manager";
import { KnowledgeMatches } from "../components/knowledge-search";
import { fieldProblem, parseTags, readKnowledgeFile } from "../components/knowledge-fields";
import KnowledgePreview from "../components/knowledge-preview";
import { knowledgePage } from "../api/knowledge";
import type { KnowledgeEntry } from "../types";

vi.mock("@/hooks/use-paged-list", () => import("@/hooks/use-paged-list.testing"));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn() }));
vi.mock("../api/knowledge", () => ({ knowledgePage: vi.fn(), saveKnowledge: vi.fn(), deleteKnowledge: vi.fn() }));
vi.mock("../api/retrieve", () => ({ retrieveKnowledge: vi.fn() }));

const entry: KnowledgeEntry = {
  id: "e1", title: "客厅动线要求", body: "通道留足宽度", kind: "standard", tags: ["客厅", "动线"], enabled: true,
  createdAt: "2026-12-18T09:00:00Z", updatedAt: "2026-12-18T09:00:00Z", revision: 1,
};
const render = () => renderToStaticMarkup(<KnowledgeManager defaults={{}} onDirty={vi.fn()} onSource={vi.fn()} />);

describe("知识库管理页", () => {
  beforeEach(() => pagedListFake.reset());
  it("管理入口、关联来源和分类齐全，不把加载和错误显示为空状态", () => {
    const html = render();
    for (const label of ["知识库", "新建知识", "导入文件", "搜索知识", "检索测试", "家具与价格", "装修风格", "知识分类", "还没有个人知识"]) {
      expect(html).toContain(label);
    }
    pagedListFake.loading = true;
    expect(render()).toContain('aria-label="加载知识"');
    expect(render()).not.toContain("还没有个人知识");
    pagedListFake.loading = false;
    pagedListFake.error = "连接失败";
    expect(render()).toContain("知识读取失败");
    expect(render()).not.toContain("还没有个人知识");
  });

  it("每页展示20条、传入过滤条件，展示账号总数、标签、启停和独立操作", () => {
    pagedListFake.remote.list = Array.from({ length: 23 }, (_, i) => ({ ...entry, id: String(i), enabled: i !== 1 }));
    pagedListFake.remote.counts = { all: 23, enabled: 22, standard: 23 };
    const html = render();
    expect(html.match(/aria-label="查看知识：/g)).toHaveLength(20);
    expect(html).toContain("已启用 22 条");
    expect(html).toContain("已停用");
    expect(html).toContain('aria-label="编辑知识：客厅动线要求"');
    expect(html).toContain('aria-label="删除知识：客厅动线要求"');
    expect(html).toContain("正在加载更多");
    const request = { page: 2, pageSize: 20 };
    pagedListFake.options!.remote!(request);
    expect(knowledgePage).toHaveBeenCalledWith(request, { kind: "all", query: "" });
  });

  it("到达上限后停止创建与导入，仍可查看已有内容", () => {
    pagedListFake.remote.list = [entry];
    pagedListFake.remote.counts = { all: 200, enabled: 190 };
    const html = render();
    expect(html).toContain("已达到 200 条知识上限");
    expect(html).toContain("查看知识：客厅动线要求");
  });

  it("检索结果提供来源，不把片段当成 HTML", () => {
    const html = renderToStaticMarkup(<KnowledgeMatches hits={[{ id: "1", source: "style", title: "简约", snippet: "<img src=x>" }]} />);
    expect(html).toContain("装修风格");
    expect(html).not.toContain("<img");
    expect(renderToStaticMarkup(<KnowledgeMatches hits={[]} />)).toContain("未找到相关资料");
  });
});

describe("知识录入", () => {
  it("处理 Markdown 和 UTF-8 文本，拒绝非文本和过大文件", async () => {
    await expect(readKnowledgeFile(new File(["\uFEFF# 正文\r\n客厅"], "设计规范.MD"))).resolves.toEqual({ title: "设计规范", body: "# 正文\n客厅" });
    await expect(readKnowledgeFile(new File(["文档"], "价格.txt"))).resolves.toEqual({ title: "价格", body: "文档" });
    await expect(readKnowledgeFile(new File(["内容"], "设计.pdf"))).rejects.toThrow("仅支持");
    await expect(readKnowledgeFile(new File([new Uint8Array([0xff])], "价格.txt"))).rejects.toThrow("UTF-8");
    await expect(readKnowledgeFile(new File(["a\0b"], "价格.txt"))).rejects.toThrow("二进制");
    await expect(readKnowledgeFile(new File([" "], "空白.txt"))).rejects.toThrow("为空");
    await expect(readKnowledgeFile(new File(["a".repeat(82000)], "说明.md"))).rejects.toThrow("太大");
  });
  it("标题、正文及标签校验，中文分隔符、重复标签和扩展字计数", () => {
    expect(parseTags(" 客厅,客厅， 过道； 玄关")).toEqual(["客厅", "过道", "玄关"]);
    expect(fieldProblem({ ...entry, title: "  " })).toBe("请填写标题");
    expect(fieldProblem({ ...entry, title: "𠮷".repeat(80) })).toBe("");
    expect(fieldProblem({ ...entry, title: "字".repeat(81) })).toContain("80");
    expect(fieldProblem({ ...entry, body: "字".repeat(20001) })).toContain("20,000");
    expect(fieldProblem({ ...entry, tags: ["字".repeat(25)] })).toContain("24");
    expect(fieldProblem({ ...entry, tags: Array.from({ length: 11 }, (_, i) => String(i)) })).toContain("10");
  });
  it("Markdown 预览保留标题与列表，不执行原始 HTML 或向外加载图片", () => {
    const html = renderToStaticMarkup(<KnowledgePreview text={"# 采光\n\n- 参考\n\n![图](https://example.org/pixel)\n\n<script>x()</script>"} />);
    expect(html).toContain("<h1>采光</h1>");
    expect(html).toContain("<li>参考</li>");
    expect(html).not.toMatch(/<script|<img|example\.org/);
  });
});
