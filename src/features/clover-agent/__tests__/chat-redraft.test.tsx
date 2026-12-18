import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ChatThread, RedraftEditor } from "../components/chat-thread";
import type { CloverAgent } from "../hooks/use-clover-agent";
import type { ChatMessage } from "../model/chat";
import { IMAGE_MODEL } from "../model/models";

const original: ChatMessage = {
  id: "turn-1", role: "user", draft: true, text: "保留客厅",
  images: ["data:image/jpeg;base64,/9j/"],
};
const queue = {
  items: [], paused: false, submitting: null, awaitingDecision: false,
  setPaused: vi.fn(), edit: vi.fn(), move: vi.fn(), remove: vi.fn(), steer: vi.fn(),
};
function agent(overrides: Partial<CloverAgent> = {}) {
  return {
    connection: "online", messages: [original], queue, busy: false, redraft: vi.fn(),
    setComposerDraft: vi.fn(), sendAll: vi.fn(), ...overrides,
  } as CloverAgent;
}
type Node = ReactElement<{ children?: ReactNode; disabled?: boolean; onClick?: () => void; className?: string }>;
function nodes(value: ReactNode): Node[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!isValidElement<Node["props"]>(value)) return [];
  return [value, ...nodes(value.props.children)];
}

describe("首轮要求调整", () => {
  it("只给起稿用户消息展示入口，入口旁保留文字与图片", () => {
    const messages: ChatMessage[] = [original, { id: "normal", role: "user", text: "普通追问" }];
    const html = renderToStaticMarkup(<ChatThread agent={agent({ messages })} onSelect={vi.fn()} />);
    expect(html.match(/调整要求/g)).toHaveLength(1);
    expect(html).toContain(original.text);
    expect(html).toContain(original.images![0]);
    expect(html).toContain("普通追问");
  });

  it.each([true, false])("只提交编辑后的文字和原消息 ID，成功时才关闭：%s", success => {
    const edit = vi.fn(), redraft = vi.fn(() => success);
    const instance = agent({ redraft });
    const content = RedraftEditor({ agent: instance, message: original, edited: "  开放式厨房  ", edit });
    const submit = nodes(content).find(n => n.props.className === "clover-primary-button")!;
    expect(submit.props.disabled).toBe(false);
    submit.props.onClick!();
    expect(redraft).toHaveBeenCalledWith("turn-1", "开放式厨房");
    expect(edit).toHaveBeenCalledTimes(success ? 1 : 0);
    expect(instance.setComposerDraft).not.toHaveBeenCalled();
    expect(instance.sendAll).not.toHaveBeenCalled();
    expect(original.text).toBe("保留客厅");
  });

  it("生成中、排队、待提案、离线、非对话模型和无效输入均不能提交", () => {
    const cases: Partial<CloverAgent>[] = [
      { busy: true }, { connection: "reconnecting" }, { model: IMAGE_MODEL },
      { queue: { ...queue, submitting: "turn-x" } },
      { queue: { ...queue, items: [{ id: "queued", model: "fixture", payload: { text: "待发", images: [], comments: [] } }] } },
      { queue: { ...queue, awaitingDecision: true } },
    ];
    const redraft = vi.fn();
    for (const [overrides, edited] of [
      ...cases.map(options => [options, "保留玄关"] as const), [{}, " "], [{}, "字".repeat(2001)],
    ] as const) {
      const content = RedraftEditor({ agent: agent({ ...overrides, redraft }), message: original, edited, edit: vi.fn() });
      const submit = nodes(content).find(n => n.props.className === "clover-primary-button")!;
      expect(submit.props.disabled).toBe(true);
      submit.props.onClick!();
    }
    expect(redraft).not.toHaveBeenCalled();
  });
});
