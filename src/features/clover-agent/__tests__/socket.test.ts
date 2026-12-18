import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestSessionTicket } from "../api/session";
import { openChat, seedDraft } from "../api/socket";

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

  it("replays unacknowledged steer by the same ID, never as a plain follow-up on older Workers", async () => {
    const { client, onEvent } = start();
    await vi.advanceTimersByTimeAsync(0);
    const request = { v: 1 as const, type: "user_message" as const, clientId: "next", text: "缩小", comments: [], images: [],
      designRevision: 2, steer: { turnId: "active" } };
    sockets[0].receive({ type: "ready", sessionId: "s", steer: true, seq: 0 });
    expect(client.supportsSteer).toBe(true);
    expect(client.send(request, request.clientId)).toBe(true);
    sockets[0].receive({ type: "turn_cancelled", turnId: "active", steered: true, seq: 3 });
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ steered: true, turnId: "active" }));
    sockets[0].close();
    await vi.advanceTimersByTimeAsync(1300);
    sockets[1].receive({ type: "ready", sessionId: "s", steer: true, seq: 3 });
    expect(sockets[1].sent.map(s => JSON.parse(s))).toEqual([request]);
    sockets[1].close();
    await vi.advanceTimersByTimeAsync(1300);
    sockets[2].ready(3);
    expect(client.supportsSteer).toBe(false);
    expect(sockets[2].sent).toHaveLength(0);
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "rejected", turnId: "next" }));
    expect(client.send(request, request.clientId)).toBe(false);
    client.close();
  });

  it("seeds a new project only after ready and never repeats accepted history", async () => {
    const turns = [{ role: "user", text: "户型" }, { role: "assistant", text: "初稿" }] as const;
    seedDraft("project", [...turns]);
    const { client } = start();
    await vi.advanceTimersByTimeAsync(0);
    const first = sockets[0];
    first.onopen!();
    expect(first.sent).toHaveLength(1);
    first.ready();
    expect(JSON.parse(first.sent[1])).toEqual({ v: 1, type: "seed_draft", turns });
    first.receive({ type: "notice", seq: 1, level: "info", message: "accepted" });
    client.close();
    const next = start();
    await vi.advanceTimersByTimeAsync(0);
    sockets[1].onopen!();
    sockets[1].ready();
    expect(sockets[1].sent).toHaveLength(1);
    next.client.close();
  });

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

  it("retrieves the history cursor after interrupted first replay without duplicating visible messages", async () => {
    const onHistory = vi.fn(), onEvent = vi.fn();
    const client = openChat("project", { onHistory, onEvent, onState: vi.fn() });
    await vi.advanceTimersByTimeAsync(0);
    const message = { type: "notice", seq: 50, level: "info", message: "previous" };
    sockets[0].receive(message);
    sockets[0].close();
    await vi.advanceTimersByTimeAsync(1300);
    const next = sockets[1];
    next.onopen!();
    expect(JSON.parse(next.sent[0]).lastSeq).toBe(0);
    next.receive(message);
    next.receive({ type: "history_end", seq: 0, before: 4 });
    next.ready(50);
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onHistory).toHaveBeenCalledWith(4, []);
    client.close();
  });

  it("only grants the matching request, never advances the replay cursor for a private claim", async () => {
    const { client, onEvent } = start();
    await vi.advanceTimersByTimeAsync(0);
    const socket = sockets[0];
    socket.ready();
    const grant = client.claimAction("proposal");
    const claim = JSON.parse(socket.sent[0]);
    expect(claim).toMatchObject({ type: "claim_action", actionId: "proposal" });
    expect(await client.claimAction("proposal")).toBeNull();
    const response = { ...claim, type: "claim_result", seq: 0, granted: true };
    socket.receive({ ...response, claimId: "wrong" });
    socket.receive(response);
    expect(await grant).toBe(claim.claimId);
    expect(onEvent).not.toHaveBeenCalled();
    const receipt = { v: 1, type: "confirm_action", actionId: "proposal", claimId: claim.claimId, approved: true, message: "ok" } as const;
    client.send(receipt, receipt.actionId);
    expect(await client.claimAction("proposal")).toBeNull();
    socket.close();
    await vi.advanceTimersByTimeAsync(1300);
    sockets[1].onopen!();
    sockets[1].ready();
    expect(sockets[1].sent.map(frame => JSON.parse(frame))).toEqual([
      { v: 1, type: "hello", projectId: "project", lastSeq: 0 }, receipt,
    ]);
    client.close();
  });

  it("denial, timeout, transport failure and disconnect release the local lock without granting permission", async () => {
    const { client } = start();
    await vi.advanceTimersByTimeAsync(0);
    const socket = sockets[0];
    socket.ready();
    const rejected = client.claimAction("p");
    socket.receive({ ...JSON.parse(socket.sent[0]), type: "claim_result", seq: 0, granted: false });
    expect(await rejected).toBeNull();
    const late = client.claimAction("p");
    await vi.advanceTimersByTimeAsync(6000);
    socket.receive({ ...JSON.parse(socket.sent[1]), type: "claim_result", seq: 0, granted: true });
    expect(await late).toBeNull();
    vi.spyOn(socket, "send").mockImplementationOnce(() => { throw new Error("offline"); });
    expect(await client.claimAction("p")).toBeNull();
    const disconnected = client.claimAction("p");
    socket.close();
    expect(await disconnected).toBeNull();
    expect(await client.claimAction("p")).toBeNull();
    client.close();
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
