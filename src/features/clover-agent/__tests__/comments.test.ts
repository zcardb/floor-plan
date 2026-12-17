import { describe, expect, it } from "vitest";
import { blankDesign } from "@/lib/floor-plan/templates";
import {
  commentsReducer,
  draftComment,
  initialCommentsState,
  nextCommentNumber,
  nextCommentPhase,
  pendingComments,
  pinnedComments,
  screenImages,
  sendIntent,
  targetAnchor,
  targetExists,
  targetLabel,
  type AgentComment,
  type CommentAction,
  type CommentsState,
} from "../model/comments";
import { connectionMachine } from "../model/connection";
import { PROTOCOL_VERSION, encodeClientMessage, parseServerMessage } from "../model/protocol";

const apply = (state: CommentsState, ...actions: CommentAction[]) => actions.reduce(commentsReducer, state);
const target = { kind: "room" as const, id: "room-1" };
const pick = (id = "c1", now = 1): CommentAction => ({ type: "pick", target, label: "客厅", id, now });

describe("connectionMachine", () => {
  it("正常连接路径：idle → authorizing → connecting → online", () => {
    let s = connectionMachine.initial;
    for (const [event, next] of [["connect", "authorizing"], ["ticket", "connecting"], ["open", "online"]] as const) {
      const r = connectionMachine.step(s, event);
      expect(r.accepted).toBe(true);
      expect(r.state).toBe(next);
      s = r.state;
    }
  });
  it("断开后进入重连，重试重新换票；票据被拒与登录过期进入 expired", () => {
    expect(connectionMachine.step("online", "close").state).toBe("reconnecting");
    expect(connectionMachine.step("reconnecting", "retry").state).toBe("authorizing");
    expect(connectionMachine.step("authorizing", "reject").state).toBe("expired");
    expect(connectionMachine.step("online", "expire").state).toBe("expired");
    expect(connectionMachine.step("expired", "retry").state).toBe("authorizing");
  });
  it("未接入停在 unavailable，可手动重试；不能从 idle 直接跳到 online", () => {
    expect(connectionMachine.step("authorizing", "fail").state).toBe("unavailable");
    expect(connectionMachine.step("unavailable", "retry").state).toBe("authorizing");
    expect(connectionMachine.step("idle", "open")).toEqual({ state: "idle", accepted: false });
    expect(connectionMachine.step("online", "ticket").accepted).toBe(false);
  });
});

describe("评论状态机", () => {
  it("草稿 → 确认进入待发送 → 发送 → 处理中 → 已解决", () => {
    expect(nextCommentPhase("draft", "confirm")).toBe("queued");
    expect(nextCommentPhase("queued", "send")).toBe("sent");
    expect(nextCommentPhase("sent", "start")).toBe("working");
    expect(nextCommentPhase("sent", "resolve")).toBe("resolved");
    expect(nextCommentPhase("working", "resolve")).toBe("resolved");
  });
  it("非法转换返回 null：已解决不能再发送，已撤回不能恢复，草稿不能直接标记已解决", () => {
    expect(nextCommentPhase("resolved", "send")).toBeNull();
    expect(nextCommentPhase("withdrawn", "edit")).toBeNull();
    expect(nextCommentPhase("draft", "resolve")).toBeNull();
    expect(nextCommentPhase("working", "edit")).toBeNull();
    expect(nextCommentPhase("queued", "resolve")).toBeNull();
  });
});

describe("commentsReducer", () => {
  it("选择部件创建草稿；再次选择改目标但保留文字与图片", () => {
    const first = apply(initialCommentsState, pick(), { type: "text", text: "换成一米八的床" }, { type: "image", image: { id: "i1", name: "a.png", url: "blob:a" } });
    expect(draftComment(first.comments)).toMatchObject({ number: 0, text: "换成一米八的床", targetLabel: "客厅" });
    const s = apply(first, { type: "pick", target: { kind: "furniture", id: "f1" }, label: "床", id: "c2", now: 2 });
    expect(s.comments).toHaveLength(1);
    expect(draftComment(s.comments)).toMatchObject({ id: "c1", targetLabel: "床", text: "换成一米八的床" });
    expect(draftComment(s.comments)!.images).toHaveLength(1);
  });
  it("确认分配图钉编号并进入待发送区；取消草稿不留痕迹", () => {
    const s = apply(initialCommentsState, pick(), { type: "text", text: "改墙" }, { type: "confirm", alive: true, nextNumber: 1 });
    expect(draftComment(s.comments)).toBeNull();
    expect(pendingComments(s.comments)).toEqual([expect.objectContaining({ number: 1, phase: "queued" })]);
    expect(pinnedComments(s.comments).map((c) => c.number)).toEqual([1]);
    const cancelled = apply(initialCommentsState, pick(), { type: "text", text: "算了" }, { type: "cancel" });
    expect(cancelled.comments).toEqual([]);
  });
  it("编号递增且撤回后不复用", () => {
    let s = apply(initialCommentsState, pick("c1"), { type: "text", text: "a" }, { type: "confirm", alive: true, nextNumber: nextCommentNumber([], 0) });
    s = apply(s, pick("c2"), { type: "text", text: "b" }, { type: "confirm", alive: true, nextNumber: nextCommentNumber(s.comments, s.issued) });
    expect(s.comments.map((c) => c.number)).toEqual([1, 2]);
    s = apply(s, { type: "withdraw", id: "c2" });
    s = apply(s, pick("c3"), { type: "text", text: "c" }, { type: "confirm", alive: true, nextNumber: nextCommentNumber(s.comments, s.issued) });
    expect(s.comments.map((c) => c.number)).toEqual([1, 3]);
  });
  it("对象已不存在时确认直接标为 orphaned，仍可发送", () => {
    let s = apply(initialCommentsState, pick(), { type: "text", text: "这里要保留" }, { type: "confirm", alive: false, nextNumber: 1 });
    expect(pendingComments(s.comments)[0]).toMatchObject({ phase: "orphaned" });
    expect(pinnedComments(s.comments)).toEqual([]);
    s = apply(s, { type: "send-all" });
    expect(s.comments[0].phase).toBe("sent");
  });
  it("目标恢复后保留已发送评论的处理阶段，不重画图钉或重新发送", () => {
    let s = apply(
      initialCommentsState,
      pick("c1"), { type: "text", text: "a" }, { type: "confirm", alive: true, nextNumber: 1 },
      pick("c2"), { type: "text", text: "b" }, { type: "confirm", alive: true, nextNumber: 2 },
      { type: "send-all" },
      { type: "start", id: "c2" },
    );
    s = apply(s, { type: "sync-targets", alive: () => false });
    expect(s.comments.map((c) => c.phase)).toEqual(["orphaned", "orphaned"]);
    expect(pendingComments(s.comments)).toEqual([]);
    expect(pinnedComments(s.comments)).toEqual([]);
    expect(apply(s, { type: "send-all" })).toEqual(s);
    s = apply(s, { type: "sync-targets", alive: () => true });
    expect(s.comments.map((c) => c.phase)).toEqual(["sent", "working"]);
    expect(pinnedComments(s.comments)).toEqual([]);
    expect(pendingComments(s.comments)).toEqual([]);
    // 尚未发送过的评论：对象删除后标为 orphaned，恢复后回到 queued
    let q = apply(initialCommentsState, pick("c1"), { type: "text", text: "a" }, { type: "confirm", alive: true, nextNumber: 1 });
    q = apply(q, { type: "sync-targets", alive: () => false });
    expect(q.comments[0].phase).toBe("orphaned");
    q = apply(q, { type: "sync-targets", alive: () => true });
    expect(q.comments[0].phase).toBe("queued");
  });
  it("单独恢复已发送记录，允许直接解决；重复回放不产生第二个图钉，也不回退已解决状态", () => {
    const comment: AgentComment = {
      id: "c1", number: 8, target, targetLabel: "客厅", text: "服务端内容", images: [], phase: "sent", createdAt: 1,
    };
    const restore = { type: "restore-sent", comment } as const;
    const s = apply(initialCommentsState, restore, restore);
    expect(s.comments).toEqual([{ ...comment, dispatched: true }]);
    expect(s.issued).toBe(8);
    expect(pendingComments(s.comments)).toEqual([]);
    expect(pinnedComments(s.comments)).toHaveLength(0);
    const done = apply(s, { type: "resolve", id: "c1" }, restore);
    expect(done.comments[0].phase).toBe("resolved");
    expect(pinnedComments(done.comments)).toEqual([]);
    const next = apply(done,
      { type: "restore-sent", comment: { ...comment, id: "older", number: 4 } },
      pick("c2"), { type: "confirm", alive: true, nextNumber: 1 },
    );
    expect(next.comments.map((c) => c.number)).toEqual([8, 4, 9]);
  });
  it("收到批量发送回执时只清理对应图钉，之后新建的待发评论仍然保留", () => {
    const local = apply(initialCommentsState,
      pick("a"), { type: "confirm", alive: true, nextNumber: 1 },
      pick("b"), { type: "confirm", alive: true, nextNumber: 2 },
      pick("new"), { type: "confirm", alive: true, nextNumber: 3 });
    expect(pinnedComments(local.comments)).toHaveLength(3);
    const sent = apply(local,
      { type: "restore-sent", comment: local.comments[0] },
      { type: "restore-sent", comment: local.comments[1] });
    expect(pinnedComments(sent.comments).map(c => c.id)).toEqual(["new"]);
    expect(sent.comments).toHaveLength(3);
  });
  it("服务端记录替换同 ID 本地副本；本地草稿保留，已发送评论不可编辑或撤回", () => {
    const local = apply(initialCommentsState, pick("c1"), { type: "confirm", alive: true, nextNumber: 1 }, pick("c2"));
    const comment = { ...local.comments[0], text: "已收到", number: 3 };
    const sent = apply(local, { type: "restore-sent", comment });
    expect(sent.comments).toEqual([{ ...comment, phase: "sent", dispatched: true }, local.comments[1]]);
    const orphaned = apply(sent, { type: "sync-targets", alive: () => false });
    expect(apply(orphaned,
      { type: "edit", id: "c1" },
      { type: "update-text", id: "c1", text: "修改" },
      { type: "withdraw", id: "c1" },
      { type: "send-all" },
    )).toEqual(orphaned);
    const done = apply(orphaned, { type: "resolve", id: "c1" }, { type: "sync-targets", alive: () => true });
    expect(done.comments[0].phase).toBe("resolved");
    expect(pendingComments(done.comments)).toEqual([]);
  });
  it("已发送的孤立评论不挤占下一轮，未发送的孤立评论仍可随消息提交一次", () => {
    const s = apply(initialCommentsState, pick("c1"), { type: "confirm", alive: true, nextNumber: 1 },
      { type: "send-all" }, { type: "sync-targets", alive: () => false },
      pick("c2"), { type: "confirm", alive: false, nextNumber: 2 }, { type: "resolve", id: "c2" });
    expect(pendingComments(s.comments).map((c) => c.id)).toEqual(["c2"]);
    const next = apply(s, { type: "send-all" });
    expect(next.comments[0]).toBe(s.comments[0]);
    expect(next.comments[1].dispatched).toBe(true);
    expect(pendingComments(next.comments)).toEqual([]);
  });
  it("历史图钉碰到同编号待发评论时只重排待发编号，历史处理进度可随对象恢复", () => {
    const local = apply(initialCommentsState, pick("new"), { type: "confirm", alive: true, nextNumber: 1 });
    const restored = apply(local,
      { type: "restore-sent", comment: { ...local.comments[0], id: "past", phase: "orphaned" } },
      { type: "start", id: "past" },
      { type: "sync-targets", alive: () => true },
    );
    expect(restored.comments.map(({ id, number, phase }) => [id, number, phase])).toEqual([
      ["new", 2, "queued"], ["past", 1, "working"],
    ]);
    expect(restored.issued).toBe(2);
    expect(pendingComments(restored.comments)).toEqual([restored.comments[0]]);
  });
  it("编辑待发送评论回到草稿，同时只保留一条草稿", () => {
    let s = apply(initialCommentsState, pick("c1"), { type: "text", text: "a" }, { type: "confirm", alive: true, nextNumber: 1 });
    s = apply(s, { type: "edit", id: "c1" });
    expect(draftComment(s.comments)?.id).toBe("c1");
    // 草稿确认后新选一条部件 → 新草稿；再编辑之前那条待发送评论，未确认的草稿被放弃
    s = apply(s, { type: "confirm", alive: true, nextNumber: 1 });
    s = apply(s, pick("c2"), { type: "text", text: "b" });
    expect(draftComment(s.comments)?.id).toBe("c2");
    s = apply(s, { type: "edit", id: "c1" });
    expect(s.comments.map((c) => [c.id, c.phase])).toEqual([["c1", "draft"]]);
    expect(draftComment(s.comments)?.id).toBe("c1");
  });
  it("已解决的评论不再变化；无法发送时 send-all 不改状态", () => {
    let s = apply(initialCommentsState, pick(), { type: "text", text: "a" }, { type: "confirm", alive: true, nextNumber: 1 }, { type: "send-all" }, { type: "start", id: "c1" }, { type: "resolve", id: "c1" });
    const resolved = s.comments[0];
    s = apply(s, { type: "update-text", id: "c1", text: "x" }, { type: "sync-targets", alive: () => false }, { type: "send-all" });
    expect(s.comments[0]).toEqual(resolved);
  });
});

describe("评论目标", () => {
  it("对象存在性与名称、图钉位置", () => {
    const design = blankDesign();
    expect(targetExists(design, target)).toBe(false);
    expect(targetLabel(design, target)).toBeNull();
    expect(targetAnchor(design, target)).toBeNull();
    const withRoom = blankDesign({ width: 4000, depth: 3000 });
    Object.assign(withRoom.rooms[0], { id: "room-1", name: "客厅" });
    expect(targetExists(withRoom, target)).toBe(true);
    expect(targetLabel(withRoom, target)).toBe("客厅");
    expect(targetAnchor(withRoom, target)).toEqual([2000, 1500]);
  });
});

describe("图片筛选", () => {
  it("只收图片、单张不超过 10 MB、最多 4 张，超出的给出原因", () => {
    const ok = { type: "image/png", size: 1000, name: "a.png" };
    expect(screenImages(0, [ok, ok, ok, ok, ok]).accepted).toHaveLength(4);
    expect(screenImages(0, [ok, ok, ok, ok, ok]).rejected[0]).toContain("最多 4 张");
    expect(screenImages(3, [ok]).accepted).toHaveLength(1);
    expect(screenImages(4, [ok]).accepted).toHaveLength(0);
    expect(screenImages(0, [{ type: "image/png", size: 10 * 1024 * 1024 + 1, name: "big.png" }]).rejected[0]).toContain("10 MB");
    expect(screenImages(0, [{ type: "application/pdf", size: 10, name: "a.pdf" }]).rejected[0]).toContain("只能附加图片");
    expect(screenImages(0, [{ type: "image/png", size: 10 * 1024 * 1024, name: "edge.png" }]).accepted).toHaveLength(1);
  });
});

describe("协议", () => {
  it("客户端消息带版本号并编码为 JSON", () => {
    const encoded = encodeClientMessage({ v: PROTOCOL_VERSION, type: "user_message", clientId: "m1", text: "你好", comments: [], designRevision: 3 });
    expect(JSON.parse(encoded)).toMatchObject({ v: 1, type: "user_message", clientId: "m1", text: "你好" });
  });
  it("解析合法服务端消息", () => {
    expect(parseServerMessage(JSON.stringify({ v: 1, type: "ready", sessionId: "s1", seq: 0 }))).toEqual({ v: 1, type: "ready", sessionId: "s1", seq: 0 });
    expect(parseServerMessage(JSON.stringify({ v: 1, type: "assistant_delta", turnId: "t1", seq: 2, delta: "好" }))).toMatchObject({ type: "assistant_delta", delta: "好" });
    expect(parseServerMessage(JSON.stringify({ v: 1, type: "tool_finished", turnId: "t1", seq: 3, callId: "k", status: "succeeded", sources: [{ title: "A", url: "https://a.example" }, { bad: 1 }] })))
      .toMatchObject({ type: "tool_finished", sources: [{ title: "A", url: "https://a.example" }] });
  });
  it("非法 JSON、版本不符、缺字段、未知类型都返回 null", () => {
    expect(parseServerMessage("not json")).toBeNull();
    expect(parseServerMessage(JSON.stringify({ v: 2, type: "ready", sessionId: "s1", seq: 0 }))).toBeNull();
    expect(parseServerMessage(JSON.stringify({ v: 1, type: "ready", seq: 0 }))).toBeNull();
    expect(parseServerMessage(JSON.stringify({ v: 1, type: "assistant_delta", turnId: "t1", seq: 2 }))).toBeNull();
    expect(parseServerMessage(JSON.stringify({ v: 1, type: "tool_finished", turnId: "t1", seq: 2, callId: "k", status: "weird" }))).toBeNull();
    expect(parseServerMessage(JSON.stringify({ v: 1, type: "unknown", seq: 1 }))).toBeNull();
    expect(parseServerMessage(JSON.stringify({ v: 1, type: "notice", seq: "1", level: "info", message: "x" }))).toBeNull();
    expect(parseServerMessage(JSON.stringify([1, 2]))).toBeNull();
  });
});

describe("AgentComment 形态", () => {
  it("已确认评论保留目标与创建时的名称快照", () => {
    const c: AgentComment = { id: "c1", number: 1, target, targetLabel: "客厅", text: "", images: [], phase: "queued", createdAt: 1 };
    expect(c.targetLabel).toBe("客厅");
  });
});

describe("发送按钮规则", () => {
  it("游客点击发送 → 触发登录（即使还没有评论）", () => {
    expect(sendIntent({ loggedIn: false, connection: "idle", pending: 0 })).toBe("login");
    expect(sendIntent({ loggedIn: false, connection: "unavailable", pending: 2 })).toBe("login");
  });
  it("已登录只有在已连接且有评论时才能发送；未接入 / 登录过期 / 没有内容都禁用", () => {
    expect(sendIntent({ loggedIn: true, connection: "online", pending: 1 })).toBe("send");
    expect(sendIntent({ loggedIn: true, connection: "online", pending: 0 })).toBe("disabled");
    expect(sendIntent({ loggedIn: true, connection: "unavailable", pending: 1 })).toBe("disabled");
    expect(sendIntent({ loggedIn: true, connection: "expired", pending: 1 })).toBe("disabled");
    expect(sendIntent({ loggedIn: true, connection: "reconnecting", pending: 1 })).toBe("disabled");
  });
});
