import { describe, expect, it } from "vitest";
import { createMachine, reconnectDelay } from "@/lib/state-machine";

const machine = createMachine<"idle" | "loading" | "done", "start" | "ok" | "reset">({
  initial: "idle",
  states: ["idle", "loading", "done"],
  transitions: {
    idle: { start: "loading" },
    loading: { ok: "done" },
    done: { reset: "idle" },
  },
});

describe("createMachine", () => {
  it("按转换表推进", () => {
    expect(machine.step("idle", "start")).toEqual({ state: "loading", accepted: true });
    expect(machine.step("loading", "ok")).toEqual({ state: "done", accepted: true });
    expect(machine.can("done", "reset")).toBe(true);
  });
  it("表里没有的转换被拒绝，状态保持不变", () => {
    expect(machine.step("idle", "ok")).toEqual({ state: "idle", accepted: false });
    expect(machine.step("done", "start")).toEqual({ state: "done", accepted: false });
    expect(machine.can("loading", "reset")).toBe(false);
  });
});

describe("reconnectDelay", () => {
  it("按指数增长并在上限封顶，带固定比例抖动", () => {
    const mid = { random: () => 0.5 };
    expect(reconnectDelay(0, { baseMs: 1000, capMs: 30000, jitter: 0.2, ...mid })).toBe(1000);
    expect(reconnectDelay(1, { baseMs: 1000, capMs: 30000, jitter: 0.2, ...mid })).toBe(2000);
    expect(reconnectDelay(3, { baseMs: 1000, capMs: 30000, jitter: 0.2, ...mid })).toBe(8000);
    expect(reconnectDelay(20, { baseMs: 1000, capMs: 30000, jitter: 0.2, ...mid })).toBe(30000);
  });
  it("抖动在 ±jitter 范围内，负数与小数按 0 次处理", () => {
    expect(reconnectDelay(2, { baseMs: 1000, capMs: 30000, jitter: 0.2, random: () => 0 })).toBe(3200);
    expect(reconnectDelay(2, { baseMs: 1000, capMs: 30000, jitter: 0.2, random: () => 1 })).toBe(4800);
    expect(reconnectDelay(-5, { baseMs: 1000, jitter: 0, random: () => 0.5 })).toBe(1000);
  });
});
