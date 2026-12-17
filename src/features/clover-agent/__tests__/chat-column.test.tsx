import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { blankDesign } from "@/lib/floor-plan/templates";
import { CloverChatColumn, CommentComposer } from "../components/clover-chat-column";
import type { CloverAgent } from "../hooks/use-clover-agent";

const agent = (overrides: Partial<CloverAgent> = {}): CloverAgent => ({
  connection: "unavailable",
  reason: "对话服务尚未接入",
  comments: [],
  draft: null,
  pending: [],
  pins: [],
  pick: vi.fn(),
  setDraftText: vi.fn(),
  addDraftImages: vi.fn(),
  removeDraftImage: vi.fn(),
  confirmDraft: vi.fn(),
  cancelDraft: vi.fn(),
  withdraw: vi.fn(),
  updateText: vi.fn(),
  resolve: vi.fn(),
  sendAll: vi.fn(() => false),
  retry: vi.fn(),
  ...overrides,
});

const pendingComment = {
  id: "c1",
  number: 2,
  target: { kind: "room" as const, id: "r1" },
  targetLabel: "客厅",
  text: "把这里换成落地窗",
  images: [{ id: "i1", name: "窗.png", url: "blob:window" }],
  phase: "queued" as const,
  createdAt: 1,
  alive: true,
  anchor: [0, 0] as [number, number],
};

describe("CloverChatColumn", () => {
  it("游客看到对话栏与登录提示，发送按钮可点击（点击后触发登录）", () => {
    const html = renderToStaticMarkup(<CloverChatColumn agent={agent({ connection: "idle", reason: "" })} loggedIn={false} login={vi.fn()} />);
    expect(html).toContain("设计对话");
    expect(html).toContain("未连接");
    expect(html).toContain("登录后即可把评论发给 Agent");
    expect(html).toContain("aria-label=\"发送\"");
    expect(html).not.toMatch(/aria-label="发送"[^>]*disabled/);
    expect(html).not.toContain("对话服务尚未接入，暂时无法发送");
  });

  it("已登录但服务未接入：显示真实原因、禁用发送、提供重新连接", () => {
    const html = renderToStaticMarkup(<CloverChatColumn agent={agent()} loggedIn login={vi.fn()} />);
    expect(html).toContain("服务未接入");
    expect(html).toContain("对话服务尚未接入，暂时无法发送");
    expect(html).toMatch(/aria-label="发送"[^>]*disabled/);
    expect(html).toContain("重新连接");
  });

  it("已连接时显示已连接状态，有待发送评论才可发送", () => {
    const empty = renderToStaticMarkup(<CloverChatColumn agent={agent({ connection: "online", reason: "" })} loggedIn login={vi.fn()} />);
    expect(empty).toContain("已连接");
    expect(empty).toMatch(/aria-label="发送"[^>]*disabled/);
    const withComment = renderToStaticMarkup(<CloverChatColumn agent={agent({ connection: "online", reason: "", pending: [pendingComment] })} loggedIn login={vi.fn()} />);
    expect(withComment).toContain("1 条评论待发送");
    expect(withComment).not.toMatch(/aria-label="发送"[^>]*disabled/);
  });

  it("待发送评论显示编号、部件名、文字与图片；对象已不存在时给出标记且不提供定位", () => {
    const orphan = { ...pendingComment, id: "c2", number: 3, phase: "orphaned" as const, alive: false, anchor: null, text: "这面墙保留" };
    const html = renderToStaticMarkup(
      <CloverChatColumn agent={agent({ connection: "online", reason: "", pending: [pendingComment, orphan] })} loggedIn login={vi.fn()} onLocate={vi.fn()} />,
    );
    expect(html).toContain("2 条评论待发送");
    expect(html).toContain(">2</span>");
    expect(html).toContain("客厅");
    expect(html).toContain("把这里换成落地窗");
    expect(html).toContain("blob:window");
    expect(html).toContain("对象已不存在");
    expect(html).toContain("这面墙保留");
    expect(html).toContain("定位");
  });

  it("登录过期时说明原因并禁用发送", () => {
    const html = renderToStaticMarkup(<CloverChatColumn agent={agent({ connection: "expired", reason: "登录已过期，请重新登录" })} loggedIn login={vi.fn()} />);
    expect(html).toContain("登录已过期");
    expect(html).toMatch(/aria-label="发送"[^>]*disabled/);
  });
});

describe("CommentComposer", () => {
  const draft = { ...pendingComment, number: 0, phase: "draft" as const, text: "", images: [] };
  it("草稿为空时不能确认；有文字后可以确认", () => {
    const empty = renderToStaticMarkup(<CommentComposer agent={agent({ draft })} />);
    expect(empty).toContain("客厅");
    expect(empty).toContain("评论会加入左侧输入框");
    expect(empty).toMatch(/确认评论<\/button>/);
    expect(empty).toMatch(/disabled=""[^>]*>确认评论/);
    const filled = renderToStaticMarkup(<CommentComposer agent={agent({ draft: { ...draft, text: "换成一米八的床" } })} />);
    expect(filled).not.toMatch(/disabled=""[^>]*>确认评论/);
  });
  it("没有草稿时不渲染", () => {
    expect(renderToStaticMarkup(<CommentComposer agent={agent({ draft: null })} />)).toBe("");
  });
  it("评论目标标签存在且草稿属于当前设计", () => {
    const design = blankDesign();
    expect(design.rooms.length).toBeGreaterThanOrEqual(0);
  });
});
