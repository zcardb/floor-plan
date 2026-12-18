import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MessageQueue } from "../components/message-queue";
import type { QueueControls } from "../model/message-queue";

const controls = (options: Partial<QueueControls>): QueueControls => ({
  items: ["桌子靠窗", "整理收纳", "调整布局"].map(text => ({
    id: text, model: "google/gemini-3.8-flash", payload: { text, comments: [], images: [] },
  })),
  paused: false, awaitingDecision: false, submitting: null,
  edit: vi.fn(), move: vi.fn(), remove: vi.fn(), setPaused: vi.fn(), ...options,
});

describe("等待队列", () => {
  it("空闲空队列不显示，首轮进行中保留暂停入口", () => {
    const queue = controls({ items: [] });
    expect(renderToStaticMarkup(<MessageQueue queue={queue} />)).toBe("");
    const html = renderToStaticMarkup(<MessageQueue queue={queue} active />);
    expect(html).toContain("等待队列 · 0");
    expect(html).toContain('aria-label="暂停队列"');
    expect(html).not.toContain("<ol");
  });

  it("已暂停可明确恢复，提供编辑和排序按钮，首尾不允许越界", () => {
    const html = renderToStaticMarkup(<MessageQueue queue={controls({ paused: true })} />);
    expect(html).toContain("等待队列 · 3 · 已暂停");
    expect(html).toContain('aria-label="恢复队列"');
    expect(html.match(/aria-label="编辑排队消息/g)).toHaveLength(3);
    expect(html).toMatch(/aria-label="上移排队消息 1"[^>]*\sdisabled=/);
    expect(html).toMatch(/aria-label="下移排队消息 3"[^>]*\sdisabled=/);
    expect(html).not.toMatch(/aria-label="上移排队消息 2"[^>]*\sdisabled=/);
  });

  it("正在提交的消息没有操作，下一条不能移到它之前", () => {
    const html = renderToStaticMarkup(<MessageQueue queue={controls({ submitting: "桌子靠窗" })} />);
    expect(html).toContain('aria-label="正在发送"');
    expect(html).not.toMatch(/aria-label="(编辑|上移|下移|移除)排队消息 1"/);
    expect(html).toMatch(/aria-label="上移排队消息 2"[^>]*\sdisabled=/);
  });
});
