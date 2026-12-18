import { describe, expect, it, vi } from "vitest";
import { messageQuery, messageQueue, QUEUE_LIMIT, queuedSummary } from "../model/message-queue";
import { CHAT_MODELS } from "../model/models";

const turn = (id: string) => ({
  id, model: CHAT_MODELS[0].id, payload: { text: id, comments: [], images: [] },
});

describe("会话队列", () => {
  it("引导发送只在回执后移除指定项，不影响暂停和余下顺序", () => {
    const queue = messageQueue("manual:steer");
    for (const id of ["a", "b", "c"]) queue.enqueue(turn(id), "previous");
    queue.setPaused(true);
    queue.finish("previous", false);
    expect(queue.read().items.map(t => t.id)).toEqual(["a", "b", "c"]);
    queue.acknowledge("b");
    queue.acknowledge("b");
    expect(queue.read().items.map(t => t.id)).toEqual(["a", "c"]);
    expect(queue.read().paused).toBe(true);
    queue.setPaused(false);
    queue.finish("previous", true);
    expect(queue.read().paused).toBe(false);
    queue.finish("b", true);
    expect(queue.read().paused).toBe(true);
  });
  it("首轮建连和等待回执时可以暂停、编辑、调序，但不能改动已提交的任务", () => {
    const queue = messageQueue("account:plan:opening");
    queue.start({ ...turn("start"), opening: { files: [], draft: true, revision: 0 } });
    queue.setPaused(true);
    const images = ["data:image/jpeg;base64,AAAA"];
    const first = turn("one");
    queue.enqueue({ ...first, payload: { ...first.payload, images } });
    queue.enqueue(turn("two"));
    expect(queue.edit("start", "覆盖")).toBe(false);
    expect(queue.edit("one", "新版要求")).toBe(true);
    expect(queue.edit("two", "   ")).toBe(false);
    queue.move("one", -1);
    expect(queue.read().items[0].id).toBe("start");
    queue.move("two", -1);
    queue.acknowledge("start");
    queue.finish("start", false);
    expect(queue.read().items.map(t => t.id)).toEqual(["two", "one"]);
    expect(queue.read().items[1].payload).toMatchObject({ text: "新版要求", images });
    expect(queue.read().paused).toBe(true);
    queue.setPaused(false);
    queue.move("one", -1, "two");
    expect(queue.read().items[0].id).toBe("two");
  });

  it("空队列可以提前暂停，恢复后只剩原来的消息", () => {
    const queue = messageQueue("account:plan:pause");
    queue.setPaused(true);
    expect(queue.read().paused).toBe(true);
    queue.enqueue(turn("later"));
    expect(queue.read().paused).toBe(true);
    queue.setPaused(false);
    expect(queue.read().items.map(item => item.id)).toEqual(["later"]);
  });
  it("离开后前一轮失败，重新进入时暂停；手动恢复后不受旧失败回放影响", () => {
    const key = "owner:plan:away";
    const first = messageQueue(key);
    first.enqueue(turn("wait"), "predecessor");
    const restored = messageQueue(key);
    restored.finish("unrelated", true);
    expect(restored.read().paused).toBe(false);
    restored.finish("predecessor", true);
    expect(restored.read().paused).toBe(true);
    restored.setPaused(false);
    restored.finish("predecessor", true);
    expect(restored.read().paused).toBe(false);
    expect(restored.read().items).toEqual([turn("wait")]);
  });

  it("队首收到回执后接替上一轮，离开时失败仍阻止下一条出队", () => {
    const key = "owner:plan:queued";
    const queue = messageQueue(key);
    queue.enqueue(turn("second"), "first");
    queue.enqueue(turn("third"), "first");
    queue.finish("first", false);
    queue.acknowledge("second");
    const restored = messageQueue(key);
    restored.finish("first", true);
    expect(restored.read().paused).toBe(false);
    restored.finish("second", true);
    expect(restored.read().paused).toBe(true);
    expect(restored.read().items).toEqual([turn("third")]);
  });

  it("分会话保留暂停状态、顺序和模型，移除最后一条后回到可发送状态", () => {
    const a = messageQueue("owner:plan:a");
    const listener = vi.fn();
    const stop = a.subscribe(listener);
    expect(a.enqueue(turn("first"))).toBe(true);
    expect(a.enqueue(turn("first"))).toBe(false);
    a.setPaused(true);
    a.enqueue({ ...turn("second"), model: CHAT_MODELS[1].id });
    expect(listener).toHaveBeenCalledTimes(3);
    stop();
    expect(messageQueue("owner:plan:b").read().items).toEqual([]);
    expect(messageQueue("other:plan:a").read().items).toEqual([]);
    expect(messageQueue("owner:other:a").read().items).toEqual([]);
    const restored = messageQueue("owner:plan:a");
    expect(restored.read().paused).toBe(true);
    expect(restored.read().items.map(item => item.id)).toEqual(["first", "second"]);
    expect(restored.remove("first")).toEqual(turn("first"));
    expect(restored.remove("first")).toBeUndefined();
    expect(restored.read().items[0].model).toBe(CHAT_MODELS[1].id);
    restored.remove("second");
    expect(messageQueue("owner:plan:a").read()).toEqual({ paused: false, items: [] });
  });

  it("队列满时保留已有消息，移除后可继续添加", () => {
    const queue = messageQueue("capacity");
    for (let i = 0; i < QUEUE_LIMIT; i++) expect(queue.enqueue(turn(String(i)))).toBe(true);
    expect(queue.enqueue(turn("extra"))).toBe(false);
    queue.remove("0");
    expect(queue.enqueue(turn("extra"))).toBe(true);
    expect(queue.read().items[QUEUE_LIMIT - 1].id).toBe("extra");
  });

  it("检索不携带 base64 图片，纯引用和图片也有可辨认的预览", () => {
    const payload = {
      text: "", images: ["data:image/jpeg;base64,xxx"], comments: [],
      quotes: [{ id: "q", messageId: "m", text: "书柜", comment: "换成原木" }],
    };
    expect(messageQuery(payload)).toBe("换成原木 书柜");
    expect(messageQuery({ ...payload, text: "长".repeat(3000) })).toHaveLength(2000);
    expect(queuedSummary({ ...turn("q"), payload })).toBe("换成原木");
    expect(queuedSummary({ ...turn("p"), payload: { ...payload, quotes: [] } })).toBe("1 张图片");
  });
});
