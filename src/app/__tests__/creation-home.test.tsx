import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pagedListFake } from "@/hooks/use-paged-list.testing";
import { blankDesign } from "@/lib/floor-plan/templates";
import { CreationComposer } from "../pages/creation-composer";
import { creationFileError, isPlan } from "../pages/creation-files";
import CreationHome from "../pages/creation-home";
import { CreationPreview } from "../pages/creation-preview";

vi.mock("@/hooks/use-paged-list", () => import("@/hooks/use-paged-list.testing"));
vi.mock("@/features/projects", () => ({ projectPage: vi.fn() }));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn() }));

const file = (name: string, size = 1) => ({ name, size } as File);
const render = (owner?: string) => renderToStaticMarkup(
  <CreationHome owner={owner} login={vi.fn()} guest={vi.fn()} manage={vi.fn()} openProject={vi.fn()} start={vi.fn()} create={vi.fn()} />,
);

describe("对话创建首页", () => {
  beforeEach(() => pagedListFake.reset());
  afterEach(() => vi.unstubAllGlobals());

  it("游客默认可输入、添加附件或进入示例，首页不读取个人项目", () => {
    const html = render();
    expect(html).toContain("你好，我是小筑");
    expect(html).toContain('aria-label="设计需求"');
    expect(html).toContain('aria-label="添加附件"');
    expect(html).toContain('aria-label="选择模型：Gemini 3.8 Flash"');
    expect(html).toContain("游客体验");
    expect(html).not.toContain("项目管理");
    expect(pagedListFake.options).toBeNull();
  });

  it("与工作台共用上次选择的对话模型，文生图不作为起稿模型", () => {
    const stored = vi.fn().mockReturnValue("anthropic/claude-sonnet-5.5");
    vi.stubGlobal("localStorage", { getItem: stored });
    expect(render("viewer")).toContain('aria-label="选择模型：Claude Sonnet 5.5"');
    stored.mockReturnValue("doubao/seedream-5");
    expect(render("viewer")).toContain('aria-label="选择模型：Gemini 3.8 Flash"');
  });

  it("已登录显示项目管理与最近项目，最近项目列表走紧凑分页", () => {
    pagedListFake.remote.list = Array.from({ length: 12 }, (_, id) => ({ id, name: "户型" + id }));
    pagedListFake.remote.total = 12;
    const html = render("viewer");
    expect(html).toContain("项目管理");
    expect(html).not.toContain("游客体验");
    expect(html.match(/aria-label="打开项目 /g)).toHaveLength(10);
    expect(html).toContain("正在加载更多");
    expect(pagedListFake.options?.pageSize).toBe(10);
  });

  it("附件可单独提交，文件类型、数量、大小和混合规则均受限", () => {
    expect(creationFileError([file("图纸.DXF"), file("a.jpg")])).toContain("单独");
    expect(creationFileError([file("a.pdf"), file("b.pdf")])).toContain("单独");
    expect(creationFileError([file("图纸.JSON", 10 * 1024 * 1024)])).toBe("");
    expect(creationFileError([file("图纸.JSON", 10 * 1024 * 1024 + 1)])).toContain("10 MB");
    expect(creationFileError([file("图片.jpg", 0)])).toContain("为空");
    expect(creationFileError(["a.JPG", "b.png", "c.webp"].map(name => file(name)))).toBe("");
    expect(creationFileError(["1.jpg", "2.png", "3.webp", "4.jpeg"].map(name => file(name)))).toContain("3 张");
    expect(creationFileError([file("图纸.exe")])).toContain("支持");
    expect(isPlan(file("户型.DXF"))).toBe(true);
    expect(isPlan(file("参考.pdf"))).toBe(false);
  });

  it("可直接描述或仅附 PDF 提交，进入工作台前不重复提交、不出现模型等待界面", () => {
    const props = {
      text: "", setText: vi.fn(), files: [], add: vi.fn(), remove: vi.fn(),
      busy: false, hasDraft: false, send: vi.fn(), action: "生成户型",
    };
    expect(renderToStaticMarkup(<CreationComposer {...props} />)).not.toContain('role="combobox"');
    const html = renderToStaticMarkup(<CreationComposer {...props} files={[file("户型.pdf")]} />);
    expect(html).toContain("PDF 仅读取前 3 页");
    expect(html).not.toMatch(/<button(?=[^>]*生成户型)[^>]*\sdisabled=/);
    const pending = renderToStaticMarkup(<CreationComposer {...props} text="三室一厅" busy />);
    expect(pending).toMatch(/<button(?=[^>]*生成户型)[^>]*\sdisabled=/);
    expect(pending).not.toMatch(/停止生成|重新生成|正在生成|改用本地起稿/);
    const followup = renderToStaticMarkup(<CreationComposer {...props} action="发送调整要求" hasDraft />);
    expect(followup).not.toContain('aria-label="添加附件"');
    expect(followup).toContain('aria-label="发送调整要求"');
  });

  it("本地图纸预览使用真实方案，保留核对事项，不显示 AI 版本控件", () => {
    const draft = { name: "两口之家", summary: "", design: blankDesign(), notes: ["请核对层高"] };
    const html = renderToStaticMarkup(<CreationPreview draft={draft} saving={false} loggedIn rename={vi.fn()} create={vi.fn()} />);
    expect(html).toContain("两口之家 平面图");
    expect(html).toContain("本地图纸预览");
    expect(html).not.toContain("版本");
    expect(html).toContain("请核对层高");
    expect(html).toContain("创建项目");
  });
});
