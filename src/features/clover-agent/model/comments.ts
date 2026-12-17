import { openingKindLabel } from "@/lib/floor-plan/hard-materials";
import { selectionPoints } from "@/lib/floor-plan/selection-anchor";
import type { Design, Point, Selection } from "@/lib/floor-plan/types";
import { wallKindName } from "@/lib/floor-plan/wall-policy";

/** 非空的部件选择：一条评论只针对画布上的一个对象。 */
export type CommentTarget = NonNullable<Selection>;

/** 评论图片：发送前使用本地预览，恢复后使用消息里返回的图片。 */
export interface CommentImage {
  id: string;
  name: string;
  url: string;
}

/** 一条评论的生命周期。 */
export type CommentPhase = "draft" | "queued" | "sent" | "working" | "resolved" | "orphaned" | "withdrawn";

export interface AgentComment {
  id: string;
  /** 画布图钉编号；确认后从 1 递增分配，草稿为 0。 */
  number: number;
  target: CommentTarget;
  /** 创建时的部件名称快照，对象被删除后仍可读。 */
  targetLabel: string;
  text: string;
  images: CommentImage[];
  phase: CommentPhase;
  createdAt: number;
  /** 是否已经随某条消息发给过 Agent；发过的评论在对象恢复后不会自动回到待发送。 */
  dispatched?: boolean;
  /** 对象被删除时保留处理进度，撤销删除不会把处理中重置成待发送。 */
  orphanedFrom?: "sent" | "working";
}

export const COMMENT_LIMITS = {
  maxImages: 4,
  maxImageBytes: 10 * 1024 * 1024,
  maxTextLength: 2000,
} as const;

export function isImageFile(file: { type: string }): boolean {
  return typeof file.type === "string" && file.type.startsWith("image/");
}

/** 校验待附加的图片：只收图片，单张不超过 10 MB，一条评论最多 4 张。返回可加入的与拒绝原因。 */
export function screenImages<T extends { type: string; size: number; name?: string }>(
  existing: number,
  files: readonly T[],
): { accepted: T[]; rejected: string[] } {
  const accepted: T[] = [];
  const rejected: string[] = [];
  let room = Math.max(0, COMMENT_LIMITS.maxImages - existing);
  for (const file of files) {
    if (!isImageFile(file)) { rejected.push(`${file.name ?? "文件"}：只能附加图片`); continue; }
    if (file.size > COMMENT_LIMITS.maxImageBytes) { rejected.push(`${file.name ?? "图片"}：超过 10 MB`); continue; }
    if (room <= 0) { rejected.push(`${file.name ?? "图片"}：一条评论最多 ${COMMENT_LIMITS.maxImages} 张图片`); continue; }
    room -= 1;
    accepted.push(file);
  }
  return { accepted, rejected };
}

/** 评论状态机：草稿确认后进入待发送区，发送后由 Agent 处理，直到已解决；对象被删除时标记为已不存在。 */
export const COMMENT_PHASES: readonly CommentPhase[] = [
  "draft", "queued", "sent", "working", "resolved", "orphaned", "withdrawn",
];

export type CommentEvent = "confirm" | "cancel" | "edit" | "send" | "start" | "resolve" | "orphan" | "restore" | "restore-sent" | "restore-working" | "withdraw";

const COMMENT_TRANSITIONS: Record<CommentPhase, Partial<Record<CommentEvent, CommentPhase>>> = {
  draft: { confirm: "queued", cancel: "withdrawn" },
  queued: { edit: "draft", send: "sent", orphan: "orphaned", withdraw: "withdrawn" },
  sent: { start: "working", resolve: "resolved", orphan: "orphaned" },
  working: { resolve: "resolved", orphan: "orphaned" },
  resolved: {},
  orphaned: {
    edit: "draft", send: "sent", restore: "queued", withdraw: "withdrawn",
    "restore-sent": "sent", "restore-working": "working", resolve: "resolved",
  },
  withdrawn: {},
};

/** 某阶段在事件后的新阶段；不允许的转换返回 null。 */
export function nextCommentPhase(phase: CommentPhase, event: CommentEvent): CommentPhase | null {
  return COMMENT_TRANSITIONS[phase][event] ?? null;
}

export type CommentAction =
  | { type: "pick"; target: CommentTarget; label: string; id: string; now: number }
  | { type: "text"; text: string }
  | { type: "image"; image: CommentImage }
  | { type: "remove-image"; imageId: string }
  /** nextNumber：调用方给出的编号下限（通常为 nextCommentNumber(comments)）；已分配过的最大编号优先。 */
  | { type: "confirm"; alive: boolean; nextNumber: number }
  | { type: "cancel" }
  | { type: "withdraw"; id: string }
  | { type: "edit"; id: string }
  | { type: "update-text"; id: string; text: string }
  | { type: "send-all" }
  | { type: "restore-sent"; comment: AgentComment }
  | { type: "start"; id: string }
  | { type: "resolve"; id: string }
  | { type: "sync-targets"; alive: (target: CommentTarget) => boolean };

export interface CommentsState {
  comments: AgentComment[];
  /** 已分配过的最大图钉编号：撤回评论后编号也不复用。 */
  issued: number;
}

export const initialCommentsState: CommentsState = { comments: [], issued: 0 };

const replace = (comments: AgentComment[], id: string, patch: Partial<AgentComment>) =>
  comments.map((c) => (c.id === id ? { ...c, ...patch } : c));

const isPending = (comment: AgentComment) =>
  !comment.dispatched && (comment.phase === "queued" || comment.phase === "orphaned");

/**
 * 纯函数归约：所有评论变更都走这里。
 * - 同时只有一条草稿（draft）；再次选部件会改草稿的目标，文字与图片保留。
 * - 确认：草稿 → queued（对象已不存在则直接标为 orphaned），分配下一个图钉编号。
 * - 取消草稿：直接移除，不留下任何东西。
 * - 撤回：从列表移除（编号不复用，由 nextNumber 计算）。
 */
export function commentsReducer(state: CommentsState, action: CommentAction): CommentsState {
  const { comments } = state;
  switch (action.type) {
    case "pick": {
      const existing = comments.find((c) => c.phase === "draft");
      if (existing) {
        return { ...state, comments: replace(comments, existing.id, { target: action.target, targetLabel: action.label }) };
      }
      return {
        ...state,
        comments: [
          ...comments,
          {
            id: action.id,
            number: 0,
            target: action.target,
            targetLabel: action.label,
            text: "",
            images: [],
            phase: "draft",
            createdAt: action.now,
          },
        ],
      };
    }
    case "text": {
      const draft = comments.find((c) => c.phase === "draft");
      if (!draft) return state;
      return { ...state, comments: replace(comments, draft.id, { text: action.text.slice(0, COMMENT_LIMITS.maxTextLength) }) };
    }
    case "image": {
      const draft = comments.find((c) => c.phase === "draft");
      if (!draft || draft.images.length >= COMMENT_LIMITS.maxImages) return state;
      return { ...state, comments: replace(comments, draft.id, { images: [...draft.images, action.image] }) };
    }
    case "remove-image": {
      const draft = comments.find((c) => c.phase === "draft");
      if (!draft) return state;
      return { ...state, comments: replace(comments, draft.id, { images: draft.images.filter((i) => i.id !== action.imageId) }) };
    }
    case "confirm": {
      const draft = comments.find((c) => c.phase === "draft");
      if (!draft) return state;
      // 编号只增不复用：即使刚撤回了一条编号更大的评论，也从已分配过的最大编号继续。
      const number = draft.number > 0
        ? draft.number
        : Math.max(state.issued + 1, action.nextNumber, ...comments.map((c) => c.number + 1));
      const confirmed: AgentComment = { ...draft, number, phase: "queued" };
      const finalComment = action.alive ? confirmed : { ...confirmed, phase: "orphaned" as const };
      return { comments: replace(comments, draft.id, finalComment), issued: Math.max(state.issued, number) };
    }
    case "cancel": {
      const draft = comments.find((c) => c.phase === "draft");
      if (!draft) return state;
      return { ...state, comments: comments.filter((c) => c.id !== draft.id) };
    }
    case "withdraw": {
      if (!comments.some((c) => c.id === action.id && isPending(c))) return state;
      return { ...state, comments: comments.filter((c) => c.id !== action.id) };
    }
    case "edit": {
      const target = comments.find((c) => c.id === action.id);
      if (!target || !isPending(target)) return state;
      const next = nextCommentPhase(target.phase, "edit");
      if (!next) return state;
      // 同时只保留一条草稿：编辑另一条时放弃未确认的草稿
      return { ...state, comments: replace(comments.filter((c) => c.phase !== "draft" || c.id === action.id), action.id, { phase: next }) };
    }
    case "update-text": {
      const target = comments.find((c) => c.id === action.id);
      if (!target || !isPending(target)) return state;
      return { ...state, comments: replace(comments, action.id, { text: action.text.slice(0, COMMENT_LIMITS.maxTextLength) }) };
    }
    case "send-all": {
      if (!comments.some(isPending)) return state;
      return {
        ...state,
        comments: comments.map((c) => {
          if (!isPending(c)) return c;
          const next = nextCommentPhase(c.phase, "send");
          return next ? { ...c, phase: next, dispatched: true } : c;
        }),
      };
    }
    case "restore-sent": {
      const { comment } = action;
      const existing = comments.find((c) => c.id === comment.id);
      const phase = existing?.phase === "resolved" ? "resolved"
        : comment.phase === "resolved" || comment.phase === "working" || comment.phase === "orphaned" ? comment.phase
        : "sent";
      const restored: AgentComment = { ...comment, phase, dispatched: true };
      let issued = Math.max(state.issued, comment.number);
      const next = comments.map((c) => {
        if (c.id === comment.id) return restored;
        // 等待历史回放时本地可能已分配图钉；只调整尚未发出的编号。
        if (!c.dispatched && c.number === comment.number) return { ...c, number: ++issued };
        return c;
      });
      if (!existing) next.push(restored);
      return { comments: next, issued };
    }
    case "start": {
      const target = comments.find((c) => c.id === action.id);
      if (target?.phase === "orphaned" && target.dispatched) {
        return { ...state, comments: replace(comments, target.id, { orphanedFrom: "working" }) };
      }
      const next = target && nextCommentPhase(target.phase, "start");
      return target && next ? { ...state, comments: replace(comments, action.id, { phase: next }) } : state;
    }
    case "resolve": {
      const target = comments.find((c) => c.id === action.id);
      if (target && isPending(target)) return state;
      const next = target && nextCommentPhase(target.phase, "resolve");
      return target && next ? { ...state, comments: replace(comments, action.id, { phase: next }) } : state;
    }
    case "sync-targets": {
      let changed = false;
      const next = comments.map((c): AgentComment => {
        if (c.phase === "queued" || c.phase === "sent" || c.phase === "working") {
          if (action.alive(c.target)) return c;
          const phase = nextCommentPhase(c.phase, "orphan");
          if (!phase) return c;
          changed = true;
          return c.phase === "queued" ? { ...c, phase } : { ...c, phase, dispatched: true, orphanedFrom: c.phase };
        }
        if (c.phase === "orphaned" && action.alive(c.target)) {
          const { orphanedFrom, ...rest } = c;
          const event = !c.dispatched ? "restore" : orphanedFrom === "working" ? "restore-working" : "restore-sent";
          const phase = nextCommentPhase(c.phase, event);
          if (!phase) return c;
          changed = true;
          return { ...rest, phase };
        }
        return c;
      });
      return changed ? { ...state, comments: next } : state;
    }
    default:
      return state;
  }
}

/** 下一个图钉编号：取已分配过的最大编号 + 1（撤回后不复用旧编号）。 */
export function nextCommentNumber(comments: AgentComment[], issued = 0): number {
  return comments.reduce((max, c) => Math.max(max, c.number), issued) + 1;
}

export function draftComment(comments: AgentComment[]): AgentComment | null {
  return comments.find((c) => c.phase === "draft") ?? null;
}

/** 左侧输入框待发送区：包括对象已删除但尚未发出的评论。 */
export function pendingComments<T extends AgentComment>(comments: readonly T[]): T[] {
  return comments.filter(isPending);
}

/** 画布上要显示图钉的评论：已确认且未解决、未撤回；对象已不存在的评论不画图钉。 */
export function pinnedComments<T extends AgentComment>(comments: readonly T[]): T[] {
  return comments.filter((c) => c.phase === "queued" || c.phase === "sent" || c.phase === "working");
}

/** 目标对象在当前方案中是否仍存在。成组家具只要还有成员存在就算存在。 */
export function targetExists(design: Design, target: CommentTarget): boolean {
  switch (target.kind) {
    case "furniture": return design.furniture.some((f) => f.id === target.id);
    case "room": return design.rooms.some((r) => r.id === target.id);
    case "wall": return design.walls.some((w) => w.id === target.id);
    case "opening": return design.openings.some((o) => o.id === target.id);
    case "separator": return (design.separators ?? []).some((s) => s.id === target.id);
    case "group": return target.ids.some((id) => design.furniture.some((f) => f.id === id));
  }
}

/** 部件在界面上的名称；对象已不存在时返回 null。 */
export function targetLabel(design: Design, target: CommentTarget): string | null {
  switch (target.kind) {
    case "furniture": return design.furniture.find((f) => f.id === target.id)?.name ?? null;
    case "room": return design.rooms.find((r) => r.id === target.id)?.name ?? null;
    case "wall": {
      const wall = design.walls.find((w) => w.id === target.id);
      return wall ? wallKindName(wall) : null;
    }
    case "opening": {
      const opening = design.openings.find((o) => o.id === target.id);
      return opening ? openingKindLabel(opening.kind) : null;
    }
    case "separator": return (design.separators ?? []).some((s) => s.id === target.id) ? "房间分隔线" : null;
    case "group": {
      const count = target.ids.filter((id) => design.furniture.some((f) => f.id === id)).length;
      return count > 0 ? `${count} 件家具` : null;
    }
  }
}

/** 图钉位置：部件轮廓外接矩形的中心（mm，方案坐标）；对象不存在时返回 null。 */
export function targetAnchor(design: Design, target: CommentTarget): Point | null {
  const pts = selectionPoints(design, target);
  if (!pts.length) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x1) x1 = x;
    if (x > x2) x2 = x;
    if (y < y1) y1 = y;
    if (y > y2) y2 = y;
  }
  return [(x1 + x2) / 2, (y1 + y2) / 2];
}

/** 发送按钮的点击结果：游客去登录；已登录且在线且有内容才发送；其余情况禁用并说明。 */
export type SendIntent = "login" | "send" | "disabled";

export function sendIntent(input: { loggedIn: boolean; connection: string; pending: number }): SendIntent {
  if (!input.loggedIn) return "login";
  if (input.connection !== "online" || input.pending === 0) return "disabled";
  return "send";
}
