import { useCallback, useEffect, useRef, useState } from "react";
import { notify } from "@/lib/notify";
import type { Design, Point } from "@/lib/floor-plan/types";
import { requestSessionTicket } from "../api/session";
import { connectionMachine, type ConnectionState } from "../model/connection";
import {
  commentsReducer,
  draftComment,
  initialCommentsState,
  nextCommentNumber,
  pendingComments,
  pinnedComments,
  screenImages,
  targetAnchor,
  targetExists,
  type AgentComment,
  type CommentImage,
  type CommentTarget,
  type CommentsState,
} from "../model/comments";

/** 界面使用的评论视图：带上目标对象当前是否仍存在以及图钉位置。 */
export interface AgentCommentView extends AgentComment {
  alive: boolean;
  anchor: Point | null;
}

export interface CloverAgentPin {
  id: string;
  number: number;
  point: Point;
}

export interface CloverAgentOptions {
  projectId: string;
  /** 已登录且不是只读模板时才尝试连接；游客只保留本地草稿，发送时去登录。 */
  connected: boolean;
  design: Design;
}

export interface CloverAgent {
  connection: ConnectionState;
  /** 无法连接时的说明（未接入 / 登录已过期等），空字符串表示无特别说明。 */
  reason: string;
  comments: AgentCommentView[];
  draft: AgentCommentView | null;
  pending: AgentCommentView[];
  pins: CloverAgentPin[];
  pick: (target: CommentTarget, label: string) => void;
  setDraftText: (text: string) => void;
  addDraftImages: (files: File[]) => void;
  removeDraftImage: (id: string) => void;
  confirmDraft: () => void;
  cancelDraft: () => void;
  withdraw: (id: string) => void;
  updateText: (id: string, text: string) => void;
  resolve: (id: string) => void;
  sendAll: () => boolean;
  retry: () => void;
}

/**
 * 评论草稿与待发送评论的会话内缓存：登录成功后工作台会按新用户重新挂载，
 * 未发送的评论和图片预览不能因此丢失，所以按项目留在内存里，刷新页面即清空。
 */
const commentCache = new Map<string, CommentsState>();

const revoke = (images: CommentImage[]) => {
  if (typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
  for (const image of images) {
    if (image.url.startsWith("blob:")) URL.revokeObjectURL(image.url);
  }
};

/**
 * 克洛弗 Agent 的会话与评论状态。
 * 连接状态由 connectionMachine 驱动；评论由 commentsReducer 驱动，本 hook 只负责副作用（换票、图片本地预览、回收）。
 */
export function useCloverAgent({ projectId, connected, design }: CloverAgentOptions): CloverAgent {
  const [connection, setConnection] = useState<ConnectionState>("idle");
  const [reason, setReason] = useState("");
  const [commentState, setCommentState] = useState<CommentsState>(commentCache.get(projectId) ?? initialCommentsState);
  const comments = commentState.comments;
  useEffect(() => { commentCache.set(projectId, commentState); }, [projectId, commentState]);
  const [attempt, setAttempt] = useState(0);
  const seq = useRef(0);
  const connectionRef = useRef(connection);
  connectionRef.current = connection;
  const newId = () => `c${Date.now().toString(36)}-${++seq.current}`;

  // 连接：登录后向 Enter Cloud 换取连接票据。Worker 未部署时停在 unavailable 并说明原因。
  useEffect(() => {
    if (!connected || !projectId) {
      setConnection("idle");
      setReason("");
      return;
    }
    let cancelled = false;
    const current = connectionRef.current;
    const event = current === "reconnecting" || current === "unavailable" || current === "expired" ? "retry" : "connect";
    setConnection(connectionMachine.step(current, event).state);
    setReason("");
    void (async () => {
      const outcome = await requestSessionTicket(projectId);
      if (cancelled) return;
      if (outcome.kind === "ticket") {
        // 已拿到票据；WebSocket 传输通道在下一阶段接入，这里如实报告尚未启用，不假装已连接。
        setConnection("unavailable");
        setReason("连接通道尚未启用");
      } else if (outcome.kind === "unauthorized") {
        setConnection("expired");
        setReason(outcome.message);
      } else {
        setConnection("unavailable");
        setReason(outcome.message);
      }
    })();
    return () => { cancelled = true; };
  }, [connected, projectId, attempt]);

  // 目标对象被删除后，待发送 / 已发送 / 处理中的评论标为「对象已不存在」；对象恢复（撤销删除）后回到待发送。
  useEffect(() => {
    const next = commentsReducer(commentState, { type: "sync-targets", alive: (t) => targetExists(design, t) });
    if (next !== commentState) setCommentState(next);
    // 只在方案变化时核对目标对象；commentState 用闭包里的当前值，避免把归约函数交给 setState。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [design]);

  const pick = useCallback((target: CommentTarget, label: string) => {
    setCommentState(commentsReducer(commentState, { type: "pick", target, label, id: newId(), now: Date.now() }));
  }, [commentState]);

  const setDraftText = useCallback((text: string) => {
    setCommentState(commentsReducer(commentState, { type: "text", text }));
  }, [commentState]);

  const addDraftImages = useCallback((files: File[]) => {
    const draft = draftComment(commentState.comments);
    if (!draft) return;
    const { accepted, rejected } = screenImages(draft.images.length, files);
    for (const message of rejected) notify.fail(message);
    let next = commentState;
    for (const file of accepted) {
      const url = typeof URL !== "undefined" && typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : "";
      const image: CommentImage = { id: `img-${Date.now().toString(36)}-${++seq.current}`, name: file.name || "图片", url };
      next = commentsReducer(next, { type: "image", image });
    }
    if (next !== commentState) setCommentState(next);
  }, [commentState]);

  const removeDraftImage = useCallback((id: string) => {
    const draft = draftComment(comments);
    const image = draft?.images.find((i) => i.id === id);
    if (image) revoke([image]);
    setCommentState(commentsReducer(commentState, { type: "remove-image", imageId: id }));
  }, [commentState, comments]);

  const confirmDraft = useCallback(() => {
    const draft = draftComment(commentState.comments);
    if (!draft) return;
    if (!draft.text.trim() && draft.images.length === 0) return;
    setCommentState(commentsReducer(
      commentState,
      { type: "confirm", alive: targetExists(design, draft.target), nextNumber: nextCommentNumber(commentState.comments, commentState.issued) },
    ));
  }, [commentState, design]);

  const cancelDraft = useCallback(() => {
    const draft = draftComment(commentState.comments);
    if (draft) revoke(draft.images);
    setCommentState(commentsReducer(commentState, { type: "cancel" }));
  }, [commentState]);

  const withdraw = useCallback((id: string) => {
    const target = comments.find((c) => c.id === id);
    if (target) revoke(target.images);
    setCommentState({ ...commentState, comments: commentState.comments.filter((c) => c.id !== id) });
  }, [commentState, comments]);

  const updateText = useCallback((id: string, text: string) => {
    setCommentState(commentsReducer(commentState, { type: "update-text", id, text }));
  }, [commentState]);

  const resolve = useCallback((id: string) => {
    setCommentState(commentsReducer(commentState, { type: "resolve", id }));
  }, [commentState]);

  const sendAll = useCallback(() => {
    if (connection !== "online") return false;
    setCommentState(commentsReducer(commentState, { type: "send-all" }));
    return true;
  }, [connection, commentState]);

  const retry = useCallback(() => setAttempt((a) => a + 1), []);

  const views: AgentCommentView[] = comments.map((c) => {
    const alive = targetExists(design, c.target);
    return { ...c, alive, anchor: alive ? targetAnchor(design, c.target) : null };
  });

  return {
    connection,
    reason,
    comments: views,
    draft: views.find((v) => v.phase === "draft") ?? null,
    pending: pendingComments(views),
    pins: pinnedComments(views).flatMap((v) => (v.alive && v.anchor ? [{ id: v.id, number: v.number, point: v.anchor }] : [])),
    pick,
    setDraftText,
    addDraftImages,
    removeDraftImage,
    confirmDraft,
    cancelDraft,
    withdraw,
    updateText,
    resolve,
    sendAll,
    retry,
  };
}
