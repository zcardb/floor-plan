import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { notify } from "@/lib/notify";
import { openChat } from "../api/socket";
import type { ChatSession } from "../api/session";
import { applyEvent, initialChat, prependHistory } from "../model/chat";
import { CHAT_MODELS, IMAGE_MODEL, findChatModel } from "../model/models";
import { commentsReducer, targetExists, type CommentsState } from "../model/comments";
import type { ConnectionState } from "../model/connection";
import { designRevision, designSnapshot } from "../model/design";
import { evaluateProposal, type PreviewMode, type ProposalReview } from "../model/preview";
import { validContent, type Content, type ServerMessage } from "../model/protocol";
import type { CloverAgentOptions } from "./use-clover-agent";

export function useConversation(
  options: CloverAgentOptions, setComments: Dispatch<SetStateAction<CommentsState>>,
  selected: string | undefined, onSession: (session: ChatSession) => void,
) {
  const { projectId, connected, design, applyDesign } = options;
  const [chat, setChat] = useState(initialChat);
  const [mode, setMode] = useState<PreviewMode>(null);
  const localTurn = useRef("");
  const [modelId, selectModel] = useState<string>(CHAT_MODELS[0].id);
  const [before, setBefore] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [submitting, setSubmitting] = useState<string | null>(null);
  const receipt = useRef<{ id: string; settle: (accepted: boolean) => void } | null>(null);
  const [connection, setConnection] = useState<ConnectionState>("idle");
  const [reason, setReason] = useState("");
  const current = useRef(design);
  current.current = design;
  const deciding = useRef("");
  const client = useRef<ReturnType<typeof openChat> | null>(null);
  const historyInFlight = useRef(false);
  const [activeSession, setActiveSession] = useState(selected);
  if (activeSession !== selected) {
    setActiveSession(selected);
    setMode(null);
    selectModel(CHAT_MODELS[0].id);
    setChat(initialChat);
    setBefore(0);
    setLoadingOlder(false);
    setSubmitting(null);
    setConnection("idle");
    setReason("");
  }

  const settle = (accepted: boolean) => {
    receipt.current?.settle(accepted);
    receipt.current = null;
  };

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
          settle(false);
          setSubmitting(null);
          notify.fail(event.message);
          return;
        }
        setChat(prev => applyEvent(prev, event));
        if (event.type === "user_message") setMode(null);
        if (event.type === "proposal" && event.turnId === localTurn.current) setMode("after");
        if ((event.type === "user_message" || event.type === "turn_failed") && receipt.current?.id === event.turnId) {
          settle(event.type === "user_message");
          setSubmitting(null);
        }
        restore(event);
      },
    }, selected);
    client.current = socket;
    return () => { socket.close(); client.current = null; settle(false); };
  }, [connected, projectId, setComments, selected, onSession]);

  const busy = !!(chat.active || submitting);
  async function submit(payload: Content) {
    if (busy || deciding.current || receipt.current || !validContent(payload)) {
      notify.fail("请检查消息和附图后再发送");
      return false;
    }
    const clientId = crypto.randomUUID();
    const ids = payload.comments.flatMap(c => c.target.kind === "group" ? c.target.ids : [c.target.id]);
    const sent = client.current?.send({
      v: 1, type: "user_message", ...payload, model: modelId, clientId, designRevision: designRevision(design),
      snapshot: modelId === IMAGE_MODEL ? { unit: "mm", rooms: [], furniture: [] } : designSnapshot(design, ids),
    }, clientId);
    if (!sent) {
      notify.fail("连接已断开，消息未发送");
      return false;
    }
    setSubmitting(clientId);
    localTurn.current = clientId;
    return new Promise<boolean>(settle => { receipt.current = { id: clientId, settle }; });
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
    model: modelId,
    setModel(id: string) { if (!busy && findChatModel(id)) selectModel(id); },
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
      const turnId = chat.active ?? submitting;
      if (turnId && !client.current?.send({ v: 1, type: "cancel", turnId })) notify.fail("连接中断，暂时无法停止回复");
    },
    resolve: (commentId: string) => {
      if (!client.current?.send({ v: 1, type: "resolve_comment", commentId }, commentId)) notify.fail("暂时无法标记评论");
    },
  };
}
