/**
 * 极小的显式状态机：一份「状态 × 事件 → 新状态」转换表。
 * 表里没有的转换一律拒绝（状态不变），调用方据此区分「已接受」与「被忽略」。
 */
export type TransitionTable<S extends string, E extends string> = {
  [K in S]?: { [T in E]?: S };
};

export interface MachineSpec<S extends string, E extends string> {
  initial: S;
  states: readonly S[];
  transitions: TransitionTable<S, E>;
}

export interface StepResult<S extends string> {
  state: S;
  /** 转换表里没有这条转换时为 false，state 保持原值。 */
  accepted: boolean;
}

export interface Machine<S extends string, E extends string> {
  readonly initial: S;
  readonly states: readonly S[];
  /** 该状态下某事件是否会被接受。 */
  can(state: S, event: E): boolean;
  /** 纯函数：给定当前状态与事件，返回新状态以及是否接受。 */
  step(state: S, event: E): StepResult<S>;
}

export function createMachine<S extends string, E extends string>(spec: MachineSpec<S, E>): Machine<S, E> {
  const { initial, states, transitions } = spec;
  const can = (state: S, event: E) => transitions[state]?.[event] !== undefined;
  const step = (state: S, event: E): StepResult<S> => {
    const next = transitions[state]?.[event];
    return next === undefined ? { state, accepted: false } : { state: next, accepted: true };
  };
  return { initial, states, can, step };
}

/**
 * 重连退避：指数增长、封顶，并按比例抖动，避免多个客户端同时重连。
 * `random` 可注入（默认 Math.random），测试传入固定值即可得到确定结果。
 */
export function reconnectDelay(
  attempt: number,
  options: { baseMs?: number; capMs?: number; jitter?: number; random?: () => number } = {},
): number {
  const { baseMs = 1000, capMs = 30000, jitter = 0.2, random = Math.random } = options;
  const n = Math.max(0, Math.floor(attempt));
  const raw = Math.min(capMs, baseMs * 2 ** Math.min(n, 10));
  const spread = raw * Math.min(Math.max(jitter, 0), 1);
  return Math.round(raw - spread + random() * spread * 2);
}
