import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MessageQueue, QueueSteer } from "../components/message-queue";
import type { QueueControls } from "../model/message-queue";
import { IMAGE_MODEL } from "../model/models";

const controls = (options: Partial<QueueControls>): QueueControls => ({
  items: ["桌子靠窗", "整理收纳", "调整布局"].map(text => ({
    id: text, model: "google/gemini-3.8-flash", payload: { text, comments: [], images: [] },
  })),
  paused: false, awaitingDecision: false, submitting: null,
  edit: vi.fn(), move: vi.fn(), remove: vi.fn(), setPaused: vi.fn(), steer: vi.fn(), ...options,
});

describe("等待队列", () => {
  it("每条都有独立的 Steer，按消息 ID 发送；待处理提案仅提示不会应用，不禁用", () => {
    const queue = controls({});
    const html = renderToStaticMarkup(<MessageQueue queue={queue} />);
    expect(html.match(/aria-label="立即引导发送第 \d 条"/g)).toHaveLength(queue.items.length);
    const target = { id: queue.items[1].id, index: 1, editing: false };
    const ordinary = QueueSteer({ queue, ...target });
    expect(ordinary.props.hint).toBe("Steer · 立即引导发送");
    const pending = QueueSteer({ queue: { ...queue, awaitingDecision: true }, ...target });
    expect(pending.props.hint).toContain("不应用原提案");
    expect(pending.props.disabled).toBe(false);
    pending.props.onClick();
    expect(queue.steer).toHaveBeenCalledExactlyOnceWith("整理收纳");
    expect(queue.move).not.toHaveBeenCalled();
    expect(queue.remove).not.toHaveBeenCalled();
  });

  it("编辑、提交或服务层禁用时，任何一条都不能提前发送", () => {
    const queue = controls({});
    for (const [change, editing, hint] of [
      [{}, true, "取消编辑"],
      [{ submitting: queue.items[0].id }, false, "正在发送"],
      [{ steerDisabled: "连接已断开" }, false, "连接已断开"],
    ] as const) {
      const button = QueueSteer({ queue: { ...queue, ...change }, id: queue.items[2].id, index: 2, editing });
      expect(button.props.disabled).toBe(true);
      expect(button.props.hint).toContain(hint);
      button.props.onClick();
    }
    expect(queue.steer).not.toHaveBeenCalled();
  });

  it("只禁用队列中的文生图任务，其他消息仍可引导发送", () => {
    const queue = controls({});
    queue.items[1].model = IMAGE_MODEL;
    const button = QueueSteer({ queue, id: queue.items[1].id, index: 1, editing: false });
    expect(button.props.hint).toBe("文生图任务不支持引导发送");
    button.props.onClick();
    expect(queue.steer).not.toHaveBeenCalled();
    const html = renderToStaticMarkup(<MessageQueue queue={queue} active />);
    expect(html).toMatch(/aria-label="立即引导发送第 2 条"[^>]*\sdisabled=/);
    expect(html).not.toMatch(/aria-label="立即引导发送第 1 条"[^>]*\sdisabled=/);
  });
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
