import { createMachine } from "@/lib/state-machine";

/** 与克洛弗 Worker 的连接状态。 */
export const CONNECTION_STATES = [
  "idle",
  "authorizing",
  "connecting",
  "online",
  "reconnecting",
  "expired",
  "unavailable",
] as const;
export type ConnectionState = (typeof CONNECTION_STATES)[number];

export type ConnectionEvent =
  | "connect"
  | "ticket"
  | "reject"
  | "open"
  | "close"
  | "fail"
  | "retry"
  | "expire"
  | "disconnect";

/**
 * - idle：未开始（游客或未进入项目）
 * - authorizing：向 Enter Cloud 换取短时连接票据
 * - connecting：已拿到票据，正在建立 WebSocket
 * - online：已连接
 * - reconnecting：连接中断，等待重连（需要重新换票）
 * - expired：登录已过期 / 票据被拒绝，需要重新登录
 * - unavailable：服务尚未接入或不可用，需要手动重试
 */
export const connectionMachine = createMachine<ConnectionState, ConnectionEvent>({
  initial: "idle",
  states: CONNECTION_STATES,
  transitions: {
    idle: { connect: "authorizing" },
    authorizing: { ticket: "connecting", reject: "expired", close: "reconnecting", fail: "unavailable", disconnect: "idle" },
    connecting: { open: "online", close: "reconnecting", reject: "expired", fail: "unavailable", disconnect: "idle" },
    online: { close: "reconnecting", expire: "expired", disconnect: "idle" },
    reconnecting: { retry: "authorizing", reject: "expired", fail: "unavailable", disconnect: "idle" },
    expired: { retry: "authorizing", connect: "authorizing", disconnect: "idle" },
    unavailable: { retry: "authorizing", connect: "authorizing", disconnect: "idle" },
  },
});

export const CONNECTION_LABELS: Record<ConnectionState, string> = {
  idle: "未连接",
  authorizing: "正在验证",
  connecting: "连接中",
  online: "已连接",
  reconnecting: "重连中",
  expired: "登录已过期",
  unavailable: "暂不可用",
};
