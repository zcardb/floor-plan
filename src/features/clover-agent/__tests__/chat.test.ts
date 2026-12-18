import { describe, expect, it } from "vitest";
import { applyEvent, initialChat, prependHistory, retryContent } from "../model/chat";
import { parseServerMessage, validContent } from "../model/protocol";

describe("Clover stream", () => {
  it("keeps each visible steer separate but recovers the full interrupted input for retries", () => {
    const first = { v: 1, type: "user_message", seq: 1, turnId: "t1", text: "画客厅",
      comments: [], images: ["data:image/jpeg;base64,AAAA"] };
    const messages = [
      first,
      { v: 1, type: "turn_started", turnId: "t1", seq: 2 },
      { v: 1, type: "assistant_delta", turnId: "t1", delta: "初步设想", seq: 3 },
      { v: 1, type: "turn_cancelled", turnId: "t1", steered: true, seq: 4 },
      { ...first, seq: 5, turnId: "t2", text: "注意采光", images: [], steerFrom: "t1" },
      { ...first, seq: 6, turnId: "t3", text: "增加收纳", images: [], steerFrom: "t2" },
    ].reduce((state, frame) => applyEvent(state, parseServerMessage(JSON.stringify(frame))!), initialChat).messages;
    const last = messages[messages.length - 1];
    expect(last.text).toBe("增加收纳");
    expect(messages[1]).toMatchObject({ text: "初步设想", status: "cancelled" });
    expect(messages[2].text).toBe("已按新要求继续");
    const input = retryContent(messages, last, "保留窗户");
    expect(input?.text).toMatch(/画客厅.*注意采光.*保留窗户/s);
    expect(input?.images).toEqual(first.images);
    expect(retryContent(messages.slice(1), last)).toBeNull();
  });
  it("keeps a draft editable, hides raw plan data, and discards stale or duplicate results", () => {
    const user = parseServerMessage(JSON.stringify({
      v: 1, seq: 1, type: "user_message", draft: true, turnId: "first", text: "画单间", images: [], comments: [],
    }))!;
    const chat = applyEvent(initialChat, user);
    expect(chat.messages[0].draft).toBe(true);
    const opened = applyEvent(chat, { v: 1, seq: 2, type: "turn_started", turnId: "first" });
    const plan = { v: 1, seq: 3, type: "draft_ready", designRevision: 123, turnId: "first",
      result: { rooms: [{ id: "hidden-id" }] }, catalogIds: { F1: "sofa" } };
    const parsed = parseServerMessage(JSON.stringify(plan))!;
    const ready = applyEvent(opened, parsed);
    expect(ready.draft).toEqual(plan);
    expect(JSON.stringify(ready.messages)).not.toContain("hidden-id");
    expect(applyEvent(ready, parsed)).toBe(ready);
    expect(applyEvent(chat, parsed).draft).toBeUndefined();
    expect(parseServerMessage(JSON.stringify({ ...plan, result: null }))).toBeNull();
    if (user.type !== "user_message") throw new Error("Expected user message");
    expect(applyEvent(ready, { ...user, seq: 4, turnId: "next" }).draft).toBeUndefined();
  });
  it("prepends older turns without reopening expired proposals or changing the live cursor", () => {
    const chat = prependHistory({ ...initialChat, seq: 55, active: "now" }, [
      { v: 1, type: "turn_started", turnId: "a", seq: 1 },
      { v: 1, type: "proposal", turnId: "a", seq: 2, actionId: "a1", text: "修改", designRevision: 1, edits: [] },
      { v: 1, type: "turn_finished", turnId: "a", seq: 3 },
    ]);
    expect(chat).toMatchObject({ seq: 55, active: "now", messages: [{ id: "a1", status: "cancelled" }] });
  });
  it("carries multiple quotes in one message, even without free text", () => {
    const quotes = ["a", "b"].map(id => ({ id, messageId: id, text: "选中的回复", comment: "再解释一下" }));
    const content = { text: "", images: [], comments: [], quotes };
    expect(validContent(content)).toBe(true);
    expect(validContent({ ...content, quotes: [...quotes, { text: "no id" }] })).toBe(false);
    expect(validContent({ ...content, quotes: Array(11).fill(quotes[0]) })).toBe(false);
    const event = parseServerMessage(JSON.stringify({ v: 1, type: "user_message", seq: 1, turnId: "c", ...content }));
    expect(applyEvent(initialChat, event!).messages).toMatchObject([{ role: "user", quotes }]);
  });
  it("replays a turn once, merging deltas and settling pending tools on cancellation", () => {
    const started = applyEvent(initialChat, { v: 1, seq: 1, turnId: "a", type: "turn_started" });
    const delta = { v: 1, seq: 2, turnId: "a", type: "assistant_delta", delta: "客厅" } as const;
    const text = applyEvent(started, delta);
    expect(applyEvent(text, delta)).toBe(text);
    const tool = applyEvent(text, { v: 1, seq: 3, turnId: "a", type: "tool_started", callId: "c", title: "检查", name: "read" });
    const ended = applyEvent(tool, { v: 1, seq: 4, turnId: "a", type: "turn_cancelled" });
    expect(ended.active).toBeNull();
    expect(ended.messages.filter(m => m.status === "running")).toHaveLength(0);
    expect(ended.messages[0].text).toBe("客厅");
  });
  it("does not accept untrusted URLs, malformed groups, or arbitrary changes", () => {
    expect(validContent({ text: "1", comments: [], images: ["http://test"] })).toBe(false);
    expect(validContent({ text: "1", images: [], comments: [{ id: "a", number: 1, target: { kind: "group" }, targetLabel: "a", text: "a", imageUrls: [] }] })).toBe(false);
    expect(parseServerMessage(JSON.stringify({ v: 1, seq: 1, type: "proposal", actionId: "a", turnId: "b", designRevision: 0, edits: [{ kind: "delete" }] }))).toBeNull();
  });
});
