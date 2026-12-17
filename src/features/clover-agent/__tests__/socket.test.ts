import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestSessionTicket } from "../api/session";
import { openChat } from "../api/socket";

vi.mock("../api/session", () => ({ requestSessionTicket: vi.fn() }));
const exchange = vi.mocked(requestSessionTicket);

class MockSocket {
  static OPEN = 1;
  readyState = 1;
  sent: string[] = [];
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (e: { data: string }) => void;
  constructor(public address: URL, public protocols: string[]) { sockets.push(this); }
  send(frame: string) { this.sent.push(frame); }
  receive(msg: object) { this.onmessage?.({ data: JSON.stringify({ v: 1, ...msg }) }); }
  close() { this.readyState = 3; this.onclose?.(); }
  ready(seq = 0) { this.receive({ type: "ready", seq, sessionId: "s" }); }
}

const sockets: MockSocket[] = [];
const start = () => {
  const onEvent = vi.fn(), onState = vi.fn();
  const client = openChat("project", { onEvent, onState });
  return { client, onEvent, onState };
};

describe("Clover socket", () => {
  beforeEach(() => {
    sockets.length = 0;
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", MockSocket);
    exchange.mockReset().mockResolvedValue({ kind: "ticket", session: { id: "s", title: "默认" }, ticket: "new", url: "wss://worker.test/ws/s" });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("waits for ready; fresh tickets and replay precede re-sending only unacknowledged frames", async () => {
    exchange.mockResolvedValueOnce({ kind: "ticket", session: { id: "s", title: "默认" }, ticket: "old", url: "wss://worker.test/ws/s" });
    const { client, onEvent, onState } = start();
    await vi.advanceTimersByTimeAsync(0);
    const first = sockets[0];
    expect(first.protocols).toEqual(["clover.v1", "old"]);
    first.onopen!();
    expect(onState).toHaveBeenLastCalledWith("connecting", "");
    first.ready();
    first.receive({ type: "notice", seq: 2, level: "info", message: "test" });
    first.receive({ type: "notice", seq: 2, level: "info", message: "test" });
    expect(onEvent).toHaveBeenCalledTimes(1);
    const request = { v: 1, type: "user_message", text: "hi", clientId: "u", comments: [], images: [], designRevision: 1 } as const;
    client.send({ ...request, comments: [], images: [] }, "u");
    client.send({ v: 1, type: "resolve_comment", commentId: "c" }, "c");
    first.close();
    await vi.advanceTimersByTimeAsync(1300);
    const second = sockets[1];
    expect(second.protocols).toEqual(["clover.v1", "new"]);
    second.onopen!();
    expect(JSON.parse(second.sent[0])).toEqual({ v: 1, type: "hello", projectId: "project", lastSeq: 2 });
    second.receive({ ...request, turnId: "u", seq: 3 });
    second.ready(3);
    expect(second.sent).toHaveLength(2);
    expect(JSON.parse(second.sent[1])).toMatchObject({ type: "resolve_comment", commentId: "c" });
    client.close();
    await vi.advanceTimersByTimeAsync(60000);
    expect(exchange).toHaveBeenCalledTimes(2);
  });

  it("stops automatic retries on expired login and allows explicit retry", async () => {
    exchange.mockResolvedValueOnce({ kind: "unauthorized", message: "expired" });
    const { client, onState } = start();
    await vi.advanceTimersByTimeAsync(90000);
    expect(onState).toHaveBeenLastCalledWith("expired", "expired");
    expect(sockets).toHaveLength(0);
    client.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(1);
    client.close();
  });

  it("does not leak tickets over an insecure remote connection or reconnect after unmount", async () => {
    exchange.mockResolvedValueOnce({ kind: "ticket", session: { id: "s", title: "默认" }, ticket: "unused", url: "ws://remote.test/ws/s" });
    const { client, onState } = start();
    await vi.advanceTimersByTimeAsync(0);
    expect(onState).toHaveBeenLastCalledWith("unavailable", expect.any(String));
    client.retry();
    client.close();
    await vi.advanceTimersByTimeAsync(10000);
    expect(sockets).toHaveLength(0);
  });
});
