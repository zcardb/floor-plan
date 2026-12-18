import { useCallback, useEffect, useRef, useState } from "react";
import { notify } from "@/lib/notify";
import type { Design, Point } from "@/lib/floor-plan/types";
import { useConversation } from "./use-conversation";
import { useSessions, type SessionControls } from "./use-sessions";
import type { ConnectionState } from "../model/connection";
import type { ChatMessage } from "../model/chat";
import { designRevision, type DesignEdit, type DesignResult } from "../model/design";
import type { ProposalReview } from "../model/preview";
import { prepareContent } from "../model/attachments";
import type { MessageContext, ReplyQuote } from "../model/protocol";
import { messageQueue, type QueueControls, type QueuedTurn } from "../model/message-queue";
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

export type MessageExtras = MessageContext;

export interface CloverAgentOptions {
  projectId: string;
  ownerId?: string;
  applyDesign: (revision: number, edits: DesignEdit[]) => DesignResult;
  installDraft?: (draft: Design, revision: number) => boolean;
  /** 已登录且不是只读模板时才尝试连接；游客只保留本地草稿，发送时去登录。 */
  connected: boolean;
  design: Design;
  prepareMessage?: QueuedTurn["prepareMessage"];
}

export interface CloverAgent {
  review?: ProposalReview;
  model: string;
  setModel: (id: string) => void;
  hasOlder: boolean;
  loadingOlder: boolean;
  loadOlder: () => void;
  sessions: SessionControls;
  draftKey: string;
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
  messages: ChatMessage[];
  busy: boolean;
  drafting?: boolean;
  draftStage?: string;
  replacement?: { design: Design; dismiss: () => void };
  queue: QueueControls;
  cancel: () => void;
  confirm: (id: string, approved: boolean) => void;
  retryTurn: (id: string) => void;
  redraft?: (id: string, text: string) => boolean;
  discardOpening?: () => void;
  composerDraft: ComposerDraft;
  setComposerDraft: (draft: ComposerDraft) => void;
  sendAll: (text?: string, files?: File[], quotes?: ReplyQuote[]) => Promise<boolean>;
  retry: () => void;
}

/**
 * 评论草稿与待发送评论的会话内缓存：登录成功后工作台会按新用户重新挂载，
 * 未发送的评论和图片预览不能因此丢失，所以按项目留在内存里，刷新页面即清空。
 */
type ComposerDraft = { text: string; files: File[]; quotes?: ReplyQuote[] };
const drafts = new Map<string, { composer: ComposerDraft; state: CommentsState }>();

/** Only the newly allocated project's default conversation consumes the handoff. */
export function beginProjectChat(owner: string, projectId: string, design: Design, input: {
  model: string; text?: string; files?: File[]; draft: boolean; unsent?: string;
}) {
  const scope = owner + ":" + projectId;
  if (input.unsent) drafts.set(scope, { composer: { text: input.unsent, files: [] }, state: initialCommentsState });
  if (!input.draft && !input.text) return;
  messageQueue(scope).start({
    id: crypto.randomUUID(), model: input.model,
    payload: { text: input.text || "根据参考资料生成可编辑的户型草稿", comments: [], images: [] },
    opening: { files: input.files ?? [], draft: input.draft, revision: designRevision(design) },
  });
}

/** A guest project receives a new id on its first explicit save to the cloud. */
export function transferGuestDraft(from: string, owner: string, projectId: string) {
  const source = "guest:" + from;
  const draft = drafts.get(source);
  if (!draft) return;
  drafts.set(owner + ":" + projectId, draft);
  drafts.delete(source);
}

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
export function useCloverAgent(options: CloverAgentOptions): CloverAgent {
  const { projectId, design, ownerId } = options;
  const scope = (ownerId ?? "guest") + ":" + projectId;
  const { sessions, selected, onSession } = useSessions(projectId, scope);
  const key = selected ? scope + ":" + selected : scope;
  const cached = () => drafts.get(key) ?? {
    composer: { text: "", files: [] }, state: initialCommentsState,
  };
  const cache = useRef(cached());
  const [activeKey, setActiveKey] = useState(key);
  const [commentState, setCommentState] = useState<CommentsState>(cache.current.state);
  if (activeKey !== key) {
    cache.current = cached();
    setActiveKey(key);
    setCommentState(cache.current.state);
  }
  const comments = commentState.comments;
  const { submit, ...conversation } = useConversation(options, setCommentState, selected, onSession, key);
  const queued = new Set(conversation.queue.items.flatMap(turn => turn.payload.comments.map(c => c.id)));
  const seq = useRef(0);
  const newId = () => crypto.randomUUID();

  useEffect(() => {
    const pending = comments.filter(c => !c.dispatched);
    cache.current.state = { issued: commentState.issued, comments: pending };
    const { text, files, quotes } = cache.current.composer;
    if (pending.length || text || files.length || quotes?.length) drafts.set(key, cache.current);
    else drafts.delete(key);
  }, [key, commentState, comments]);

  const sessionDraft = cache.current;
  function setComposerDraft(draft: ComposerDraft) {
    if (sessionDraft !== cache.current) return;
    sessionDraft.composer = draft;
    if (draft.text || draft.files.length || draft.quotes?.length || sessionDraft.state.comments.length) drafts.set(key, sessionDraft);
    else drafts.delete(key);
  }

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
    setCommentState(prev => commentsReducer(prev, { type: "withdraw", id }));
  }, [comments]);

  const updateText = useCallback((id: string, text: string) => {
    setCommentState(commentsReducer(commentState, { type: "update-text", id, text }));
  }, [commentState]);

  async function sendAll(text = "", files: File[] = [], quotes: ReplyQuote[] = []) {
    const pending = pendingComments(comments).filter(c => !queued.has(c.id));
    try {
      const payload = await prepareContent(text, files, pending, c => targetExists(design, c.target));
      if (sessionDraft !== cache.current) return false;
      if (!await submit({ ...payload, quotes })) return false;
      for (const c of pending) revoke(c.images);
      return true;
    } catch {
      notify.fail("无法读取图片，请更换图片后再试");
      return false;
    }
  }

  const views: AgentCommentView[] = comments.map((c) => {
    const alive = targetExists(design, c.target);
    return { ...c, alive, anchor: alive ? targetAnchor(design, c.target) : null };
  });

  return {
    ...conversation,
    sessions,
    draftKey: key,
    reason: options.ownerId && !options.connected && !projectId.startsWith("builtin-template:")
      ? "请先将项目保存到云端" : conversation.reason,
    composerDraft: cache.current.composer,
    setComposerDraft,
    comments: views,
    draft: views.find((v) => v.phase === "draft") ?? null,
    pending: pendingComments(views).filter(c => !queued.has(c.id)),
    pins: pinnedComments(views).flatMap((v) => (v.alive && v.anchor ? [{ id: v.id, number: v.number, point: v.anchor }] : [])),
    pick,
    setDraftText,
    addDraftImages,
    removeDraftImage,
    confirmDraft,
    cancelDraft,
    withdraw,
    updateText,
    sendAll,
  };
}
