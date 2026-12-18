import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import { notify } from "@/lib/notify";
import { loadPlanDraft } from "@/features/ai-design";
import { useDraftResult } from "./use-draft-result";
import { openChat } from "../api/socket";
import type { ChatSession } from "../api/session";
import { applyEvent, initialChat, prependHistory, retryContent, type ChatMessage } from "../model/chat";
import { IMAGE_MODEL, findChatModel } from "../model/models";
import { readChatModel, rememberChatModel } from "../model/model-preferences";
import { commentsReducer, targetExists, type CommentsState } from "../model/comments";
import type { ConnectionState } from "../model/connection";
import { designRevision, designSnapshot } from "../model/design";
import { evaluateProposal, type PreviewMode, type ProposalReview } from "../model/preview";
import { validContent, type Content, type ServerMessage, type SteerTarget } from "../model/protocol";
import { messageQuery, messageQueue, QUEUE_LIMIT, type QueuedTurn } from "../model/message-queue";
import type { CloverAgentOptions } from "./use-clover-agent";

export function useConversation(
  options: CloverAgentOptions, setComments: Dispatch<SetStateAction<CommentsState>>,
  selected: string | undefined, onSession: (session: ChatSession) => void, scope: string,
) {
  const { projectId, connected, design, applyDesign } = options;
  const queue = useMemo(() => messageQueue(scope), [scope]);
  const waiting = useSyncExternalStore(queue.subscribe, queue.read, queue.read);
  const [chat, setChat] = useState(initialChat);
  const [mode, setMode] = useState<PreviewMode>(null);
  const localTurn = useRef("");
  const [modelId, selectModel] = useState(readChatModel);
  const [before, setBefore] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [startError, setStartError] = useState("");
  const [fileNote, setFileNote] = useState("");
  const initialPrepare = useRef(options.prepareMessage);
  const receipt = useRef<{
    id: string; controller: AbortController; sent: boolean; settle: (accepted: boolean) => void;
  } | null>(null);
  const [connection, setConnection] = useState<ConnectionState>("idle");
  const [reason, setReason] = useState("");
  const current = useRef(design);
  current.current = design;
  const deciding = useRef("");
  const client = useRef<ReturnType<typeof openChat> | null>(null);
  const historyInFlight = useRef(false);
  const [activeSession, setActiveSession] = useState(scope);
  if (activeSession !== scope) {
    setActiveSession(scope);
    setMode(null);
    selectModel(readChatModel());
    setChat(initialChat);
    setBefore(0);
    setLoadingOlder(false);
    setSubmitting(null);
    setStartError("");
    setFileNote("");
    setConnection("idle");
    setReason("");
  }

  const settle = useCallback((accepted: boolean) => {
    const pending = receipt.current;
    receipt.current = null;
    if (!accepted) pending?.controller.abort();
    pending?.settle(accepted);
  }, []);

  useEffect(() => {
    if (!connected || !projectId) return;
    const restore = (event: ServerMessage) => {
      if (event.type === "user_message") {
        for (const c of event.comments) {
          const time = Date.now();
          const alive = targetExists(current.current, c.target);
          setComments(prev => commentsReducer(prev, {
            type: "restore-sent",
            comment: {
              ...c, createdAt: time, phase: alive ? "sent" : "orphaned",
              images: c.imageUrls.map((url, i) => ({ id: c.id + "-" + i, name: "评论附图", url })),
            },
          }));
        }
      } else if (event.type === "comment_update" && event.status === "resolved") {
        setComments(prev => commentsReducer(prev, { type: "resolve", id: event.commentId }));
      }
    };
    const socket = openChat(projectId, {
      onSession,
      onHistory(cursor, events) {
        setBefore(cursor);
        historyInFlight.current = false;
        setLoadingOlder(false);
        if (!events.length) return;
        setChat(prev => prependHistory(prev, events));
        events.forEach(restore);
      },
      onState(state, message) {
        if (state !== "online") {
          historyInFlight.current = false;
          setLoadingOlder(false);
        }
        setConnection(state);
        setReason(message);
        if (state === "expired" || state === "unavailable") {
          settle(false);
          setSubmitting(null);
        }
      },
      onEvent(event) {
        if (event.type === "rejected") {
          if (receipt.current?.id !== event.turnId) return;
          if (queue.read().items[0]?.opening) setStartError(event.message);
          queue.setPaused(true);
          settle(false);
          setSubmitting(null);
          notify.fail(event.message);
          return;
        }
        setChat(prev => applyEvent(prev, event));
        if (event.type === "user_message") {
          // 首次回放也可能包含离开前尚未收到回执的消息，按原 ID 出队，切勿重复计费。
          queue.acknowledge(event.turnId);
          setMode(null);
          if (receipt.current?.id === event.turnId) settle(true);
        }
        if (event.type === "proposal" && event.turnId === localTurn.current) setMode("after");
        if (event.type === "turn_failed" || event.type === "turn_finished" || event.type === "turn_cancelled") {
          queue.finish(event.turnId, event.type === "turn_failed" || (event.type === "turn_cancelled" && !event.steered));
          if (event.type === "turn_failed" && receipt.current?.id === event.turnId) settle(false);
        }
        // user_message 和 turn_started 分两帧回到浏览器，中间不能派发下一轮。
        if (event.type === "turn_started" || event.type === "turn_failed" || event.type === "turn_cancelled") {
          setSubmitting(id => id === event.turnId ? null : id);
        }
        restore(event);
      },
    }, selected);
    client.current = socket;
    return () => {
      socket.close();
      client.current = null;
      localTurn.current = "";
      deciding.current = "";
      historyInFlight.current = false;
      settle(false);
    };
  }, [connected, projectId, setComments, selected, onSession, queue, settle]);

  const { resolving, result, replacement } = useDraftResult(chat.draft, options, localTurn.current, queue.setPaused);
  const head = waiting.items[0];
  const opening = head?.opening ? head : undefined;
  const busy = !!(chat.active || submitting || resolving || (opening && !startError));
  const deliver = useCallback(({ id, model, payload, prepareMessage, opening }: QueuedTurn, steer?: SteerTarget) => {
    const socket = client.current;
    if (!socket || receipt.current) return Promise.resolve(false);
    const controller = new AbortController();
    const { signal } = controller;
    setSubmitting(id);
    return new Promise<boolean>(resolve => {
      const flight = { id, controller, sent: false, settle: resolve };
      receipt.current = flight;
      const send = async () => {
        const source = opening?.draft
          ? await (await loadPlanDraft()).prepareDraftInput(opening.files, signal)
          : undefined;
        if (signal.aborted) return;
        if (source?.notes.length) setFileNote(source.notes.join("；"));
        const prepare = prepareMessage ?? initialPrepare.current;
        const extras = model === IMAGE_MODEL ? undefined
          : await prepare?.(messageQuery(payload), current.current, signal);
        if (signal.aborted || client.current !== socket || receipt.current !== flight) return;
        const latest = current.current;
        const comments = payload.comments.map(c => ({ ...c, orphaned: !targetExists(latest, c.target) }));
        const ids = comments.flatMap(c => c.target.kind === "group" ? c.target.ids : [c.target.id]);
        flight.sent = socket.send({
          ...extras, ...payload, comments, v: 1, type: "user_message", model, clientId: id, steer,
          images: source?.images.length ? source.images : payload.images,
          draft: source ? { catalog: source.catalog } : undefined,
          designRevision: opening?.revision ?? designRevision(latest),
          snapshot: source || model === IMAGE_MODEL ? { unit: "mm", rooms: [], furniture: [] } : designSnapshot(latest, ids),
        }, id);
        if (!flight.sent) throw new Error("disconnected");
        localTurn.current = id;
      };
      void send().catch(error => {
        if (receipt.current !== flight) return;
        queue.setPaused(true);
        setSubmitting(null);
        settle(false);
        if (opening) setStartError(error instanceof Error && /[\u4e00-\u9fa5]/.test(error.message)
          ? error.message : "首条消息未发送，请检查连接后重试");
        else notify.fail("消息未发出，请检查连接后重试");
      });
    });
  }, [queue, settle]);

  useEffect(() => {
    if (!head || startError || connection !== "online" || submitting || chat.active || resolving ||
        chat.proposal || replacement || deciding.current) return;
    if (queue.read().items[0] === head && (head.opening || !queue.read().paused)) void deliver(head);
  }, [head, waiting.paused, connection, submitting, chat.active, chat.proposal, resolving, replacement, startError, queue, deliver]);

  async function submit(payload: Content) {
    if (!validContent(payload)) {
      notify.fail("请检查消息和附图后再发送");
      return false;
    }
    const turn = { id: crypto.randomUUID(), model: modelId, payload, prepareMessage: options.prepareMessage };
    if (!busy && !deciding.current && !receipt.current && !chat.proposal && !replacement &&
        !queue.read().paused && !queue.read().items.length) {
      return deliver(turn);
    }
    if (queue.enqueue(turn, chat.active ?? submitting ?? receipt.current?.id)) return true;
    notify.fail(`每个对话最多排队 ${QUEUE_LIMIT} 条消息`);
    return false;
  }

  const candidate = useMemo(() => chat.proposal && evaluateProposal(design, chat.proposal), [design, chat.proposal]);
  const review: ProposalReview | undefined = candidate && {
    ...candidate, mode: candidate.after ? mode : null, setMode,
  };

  const activeImage = chat.active && chat.messages.some(m => m.id === chat.active && m.model === IMAGE_MODEL);
  const steerDisabled = connection !== "online" ? "连接恢复后可引导发送"
    : opening || submitting || resolving ? "请等待当前消息确认"
    : replacement ? "请先确认或保留当前户型"
    : activeImage ? "文生图任务不支持中途引导"
    : (chat.active || chat.proposal) && !client.current?.supportsSteer ? "当前连接不支持引导，请重新连接"
    : undefined;

  function steer(id: string) {
    if (steerDisabled || deciding.current || receipt.current) return;
    const turn = queue.read().items.find(item => item.id === id);
    if (!turn || turn.opening || turn.model === IMAGE_MODEL) return;
    // Target the exact version of the work the user saw. The DO checks it
    // again after retrieval and on replay, before interrupting anything.
    const target = chat.proposal ? {
      turnId: chat.proposal.turnId, actionId: chat.proposal.actionId, feedback: review?.failure?.slice(0, 500),
    } : chat.active ? { turnId: chat.active } : undefined;
    void deliver(turn, target);
  }

  async function confirm(id: string, approved: boolean) {
    const proposal = chat.proposal;
    const socket = client.current;
    if (!socket || proposal?.actionId !== id || deciding.current || receipt.current || busy || connection !== "online" || (approved && !review?.after)) return;
    deciding.current = id;
    try {
      const claimId = await socket.claimAction(id);
      if (client.current !== socket) return;
      if (!claimId) return notify.fail("未取得提案确认权，请检查连接或其他窗口的处理结果。");
      setMode(null);
      // 授权往返期间可能发生手改，applyDesign 对最新画布再做版本核验。
      let result = { ok: false, message: "已拒绝修改" };
      if (approved) {
        try {
          result = applyDesign(proposal.designRevision, proposal.edits);
        } catch {
          result = { ok: false, message: "应用出错，请核对当前方案。" };
        }
      }
      if (!socket.send({ v: 1, type: "confirm_action", actionId: id, claimId, approved: result.ok, message: result.message }, id)) {
        notify.fail(result.message + " 对话状态未同步。");
      }
    } finally {
      if (deciding.current === id) deciding.current = "";
    }
  }

  function redraft(id: string, text: string) {
    const user = chat.messages.find(m => m.id === id && m.role === "user" && m.draft);
    if (!user || (!text.trim() && !user.steerFrom) || text.length > 2000 || busy || opening || chat.proposal || replacement || connection !== "online") return false;
    if (receipt.current || queue.read().items.length) {
      notify.fail("请先处理等待队列");
      return false;
    }
    if (modelId === IMAGE_MODEL) {
      notify.fail("请选择对话模型重新生成户型");
      return false;
    }
    const payload = retryContent(chat.messages, user, text.trim());
    if (!payload) {
      notify.fail("请先加载之前的要求，或缩短补充内容");
      return false;
    }
    // A regeneration is a new candidate, never an instruction to overwrite an existing canvas.
    queue.start({
      id: crypto.randomUUID(), model: modelId, prepareMessage: options.prepareMessage,
      payload,
      opening: { draft: true, files: [], revision: -1 },
    });
    return true;
  }

  async function retryTurn(id: string) {
    if (opening && startError) {
      setStartError("");
      return;
    }
    if (modelId === IMAGE_MODEL) return notify.fail("请选择对话模型重试");
    const user = chat.messages.find(m => m.role === "user" && "error-" + m.id === id);
    if (!user) return notify.fail("暂时无法重试");
    if (user.draft) return redraft(user.id, user.text);
    const payload = retryContent(chat.messages, user);
    if (!payload) return notify.fail("请先加载之前的要求再重试");
    await submit(payload);
  }

  const drafting = !!(opening?.opening?.draft || resolving || (chat.active &&
    chat.messages.some(m => m.id === chat.active && m.draft)));
  const draftStage = startError ? "起稿未发送" : resolving ? "校验尺寸与布局"
    : opening ? connection !== "online" ? "正在连接设计对话"
      : opening.opening?.files.length ? "正在处理参考资料" : "正在准备设计需求"
    : chat.messages.find(m => m.role === "tool" && m.status === "running")?.title ?? "正在生成户型";
  let messages = chat.messages;
  if (opening && !messages.some(m => m.id === opening.id)) {
    const pending: ChatMessage = { role: "user", id: opening.id, text: opening.payload.text, model: opening.model };
    messages = [...messages, pending, startError
      ? { role: "error", id: "error-" + pending.id, text: startError, retryable: true }
      : { role: "tool", id: "preparing-" + pending.id, status: "running", title: draftStage, text: "" }];
  }
  if (result) messages = messages.map(m => {
    if (m.id !== "plan-" + result.event.turnId) return m;
    if (result.error) return { ...m, role: "error", id: "error-" + result.event.turnId, retryable: true, text: result.summary };
    return { ...m, title: replacement ? "新草稿待确认" : "户型已生成", text: [result.summary, fileNote].filter(Boolean).join("\n") };
  });

  return {
    review,
    drafting, draftStage, replacement, redraft,
    discardOpening: opening && startError ? () => {
      queue.remove(opening.id);
      setStartError("");
    } : undefined,
    queue: {
      ...waiting, items: opening ? waiting.items.slice(1) : waiting.items, submitting, awaitingDecision: !!chat.proposal || !!replacement,
      setPaused: queue.setPaused,
      steer, steerDisabled,
      edit: (id: string, text: string) => id !== receipt.current?.id && queue.edit(id, text),
      move: (id: string, direction: -1 | 1) => queue.move(id, direction, receipt.current?.id),
      remove(id: string) {
        if (receipt.current?.id === id) return;
        const item = queue.remove(id);
        if (!item) return;
        for (const c of item.payload.comments) {
          setComments(prev => commentsReducer(prev, { type: "withdraw", id: c.id }));
        }
      },
    },
    model: modelId,
    setModel(id: string) {
      if (busy || !findChatModel(id)) return;
      selectModel(id);
      rememberChatModel(id);
    },
    loadingOlder, hasOlder: before > 0,
    loadOlder() {
      if (before && !historyInFlight.current && client.current?.send({ v: 1, type: "history", before })) {
        historyInFlight.current = true;
        setLoadingOlder(true);
      }
    },
    messages, connection, reason, submit, busy, confirm, retryTurn,
    retry: () => client.current?.retry(),
    cancel: () => {
      if ((opening && !receipt.current?.sent) || (receipt.current && !receipt.current.sent)) {
        if (opening) setStartError("已停止发送，原需求已保留");
        queue.setPaused(true);
        settle(false);
        setSubmitting(null);
        return;
      }
      const turnId = submitting ?? chat.active;
      if (turnId && !client.current?.send({ v: 1, type: "cancel", turnId })) notify.fail("连接中断，暂时无法停止回复");
    },
    resolve: (commentId: string) => {
      if (!client.current?.send({ v: 1, type: "resolve_comment", commentId }, commentId)) notify.fail("暂时无法标记评论");
    },
  };
}
