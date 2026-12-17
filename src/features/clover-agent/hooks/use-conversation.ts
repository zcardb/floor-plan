import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import { notify } from "@/lib/notify";
import { openChat } from "../api/socket";
import type { ChatSession } from "../api/session";
import { applyEvent, initialChat, prependHistory } from "../model/chat";
import { IMAGE_MODEL, findChatModel } from "../model/models";
import { readChatModel, rememberChatModel } from "../model/model-preferences";
import { commentsReducer, targetExists, type CommentsState } from "../model/comments";
import type { ConnectionState } from "../model/connection";
import { designRevision, designSnapshot } from "../model/design";
import { evaluateProposal, type PreviewMode, type ProposalReview } from "../model/preview";
import { validContent, type Content, type ServerMessage } from "../model/protocol";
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
          queue.finish(event.turnId, event.type === "turn_failed");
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

  const busy = !!(chat.active || submitting);
  const deliver = useCallback(({ id, model, payload, prepareMessage }: QueuedTurn) => {
    const socket = client.current;
    if (!socket || receipt.current) return Promise.resolve(false);
    const controller = new AbortController();
    const { signal } = controller;
    setSubmitting(id);
    return new Promise<boolean>(resolve => {
      const flight = { id, controller, sent: false, settle: resolve };
      receipt.current = flight;
      const send = async () => {
        const extras = model === IMAGE_MODEL ? undefined
          : await prepareMessage?.(messageQuery(payload), current.current, signal);
        if (signal.aborted || client.current !== socket || receipt.current !== flight) return;
        const latest = current.current;
        const comments = payload.comments.map(c => ({ ...c, orphaned: !targetExists(latest, c.target) }));
        const ids = comments.flatMap(c => c.target.kind === "group" ? c.target.ids : [c.target.id]);
        flight.sent = socket.send({
          ...extras, ...payload, comments, v: 1, type: "user_message", model, clientId: id,
          designRevision: designRevision(latest),
          snapshot: model === IMAGE_MODEL ? { unit: "mm", rooms: [], furniture: [] } : designSnapshot(latest, ids),
        }, id);
        if (!flight.sent) throw new Error("disconnected");
        localTurn.current = id;
      };
      void send().catch(() => {
        if (receipt.current !== flight) return;
        queue.setPaused(true);
        setSubmitting(null);
        settle(false);
        notify.fail("消息未发出，请检查连接后重试");
      });
    });
  }, [queue, settle]);

  const head = waiting.items[0];
  useEffect(() => {
    if (!head || waiting.paused || connection !== "online" || busy || chat.proposal || deciding.current) return;
    if (queue.read().items[0] === head && !queue.read().paused) void deliver(head);
  }, [head, waiting.paused, connection, busy, chat.proposal, queue, deliver]);

  async function submit(payload: Content) {
    if (!validContent(payload)) {
      notify.fail("请检查消息和附图后再发送");
      return false;
    }
    const turn = { id: crypto.randomUUID(), model: modelId, payload, prepareMessage: options.prepareMessage };
    if (!busy && !deciding.current && !receipt.current && !chat.proposal && !queue.read().items.length) {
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

  async function confirm(id: string, approved: boolean) {
    const proposal = chat.proposal;
    const socket = client.current;
    if (!socket || proposal?.actionId !== id || deciding.current || busy || connection !== "online" || (approved && !review?.after)) return;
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

  async function retryTurn(id: string) {
    if (modelId === IMAGE_MODEL) return notify.fail("请选择对话模型重试");
    const user = chat.messages.find(m => m.role === "user" && "error-" + m.id === id);
    if (!user) return notify.fail("暂时无法重试");
    await submit({ text: user.text, comments: user.comments ?? [], images: user.images ?? [], quotes: user.quotes });
  }

  return {
    review,
    queue: {
      ...waiting, submitting, awaitingDecision: !!chat.proposal,
      setPaused: queue.setPaused,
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
    messages: chat.messages, connection, reason, submit, busy, confirm, retryTurn,
    retry: () => client.current?.retry(),
    cancel: () => {
      if (receipt.current && !receipt.current.sent) {
        queue.setPaused(true);
        settle(false);
        setSubmitting(null);
        return;
      }
      const turnId = chat.active ?? submitting;
      if (turnId && !client.current?.send({ v: 1, type: "cancel", turnId })) notify.fail("连接中断，暂时无法停止回复");
    },
    resolve: (commentId: string) => {
      if (!client.current?.send({ v: 1, type: "resolve_comment", commentId }, commentId)) notify.fail("暂时无法标记评论");
    },
  };
}
