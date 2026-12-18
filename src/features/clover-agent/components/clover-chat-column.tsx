import { useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import {
  ArrowUp, ImagePlus, ListPlus, Loader2, MapPin, MousePointer2, PanelLeftClose, Pause, Play, Plus, RefreshCw, SlidersHorizontal, Square, X,
} from "lucide-react";
import { notify } from "@/lib/notify";
import { PlanThumbnail } from "@/components/plan-thumbnail/plan-thumbnail";
import { CONNECTION_LABELS } from "../model/connection";
import { COMMENT_LIMITS, screenImages, sendIntent } from "../model/comments";
import { CHAT_LIMITS } from "../model/chat";
import { QUEUE_LIMIT } from "../model/message-queue";
import { IMAGE_MODEL } from "../model/models";
import type { CloverAgent } from "../hooks/use-clover-agent";
import { ChatButton, DropHint, Images } from "./chat-controls";
import { ChatModelMenu } from "./chat-model-menu";
import { ChatThread, type StylePreviewProps } from "./chat-thread";
import { MessageQueue } from "./message-queue";
import { PendingQuotes, QuoteSelection } from "./chat-quotes";
import { NewSession, SessionList } from "./session-menu";
import "./clover-chat.css";

/** 共用粘贴与拖放规则，纯文本仍交给浏览器，文件不交给画布或浏览器打开。 */
function useImageDrop(add: (files: File[]) => void) {
  const [dragging, setDragging] = useState(false);
  const handlers: HTMLAttributes<HTMLElement> = {
    onDragOver(event) {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      setDragging(true);
    },
    onDragLeave(event) {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
    },
    onDrop(event) {
      setDragging(false);
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      event.stopPropagation();
      add(Array.from(event.dataTransfer.files));
    },
    onPaste(event) {
      if (!event.clipboardData.files.length) return;
      event.preventDefault();
      add(Array.from(event.clipboardData.files));
    },
  };
  return { handlers, dragging };
}

export interface CloverChatColumnProps extends StylePreviewProps {
  /** 工作台传入项目切换菜单，避免对话模块依赖编辑器路由。 */
  renderProjectMenu?: (options: { triggerTitle: string; history: ReactNode }) => ReactNode;
  agent: CloverAgent;
  composerTools?: ReactNode;
  onReplaceDraft?: () => void;
  discussion?: { image: File; caption: string };
  onDiscussionAdded?: () => void;
  loggedIn: boolean;
  login: () => void;
  onCollapse?: () => void;
  onLocate?: (commentId: string) => void;
  selectionActive?: boolean;
  onSelectObject?: () => void;
}

function ConnectionNote({ agent, loggedIn, login }: CloverChatColumnProps) {
  if (!loggedIn) return <p className="clover-note">登录后可发送消息</p>;
  if (agent.connection === "idle") return <p className="clover-note">{agent.reason || "只读模板暂不支持对话"}</p>;
  const expired = agent.connection === "expired";
  if (!expired && agent.connection !== "unavailable") return null;
  return (
    <div className="clover-note" role="status">
      <span>{agent.reason || CONNECTION_LABELS[agent.connection]}</span>
      <button type="button" className="clover-link-button" onClick={expired ? login : agent.retry}>
        {expired ? "重新登录" : <><RefreshCw size={12} />重新连接</>}
      </button>
    </div>
  );
}

function PendingComments({ agent, onLocate }: CloverChatColumnProps) {
  if (!agent.pending.length) return null;
  return (
    <ul className="clover-pending" aria-label={`${agent.pending.length} 条评论待发送`}>
      {agent.pending.map(c => (
        <li key={c.id} className="clover-reference">
          <div className="clover-reference-head">
            <span className="clover-pin-number">{c.number}</span>
            <strong>{c.targetLabel}</strong>
            {!c.alive ? <span className="clover-orphan-tag">对象已不存在</span> : onLocate && (
              <ChatButton label={`定位评论 ${c.number}`} onClick={() => onLocate(c.id)}><MapPin size={14} /></ChatButton>
            )}
            <ChatButton label={`删除评论 ${c.number}`} onClick={() => agent.withdraw(c.id)}><X size={14} /></ChatButton>
          </div>
          <textarea aria-label={`编辑评论 ${c.number}`} rows={1} placeholder="补充评论…"
            value={c.text} maxLength={COMMENT_LIMITS.maxTextLength} onChange={e => agent.updateText(c.id, e.target.value)} />
          <Images images={c.images} />
        </li>
      ))}
    </ul>
  );
}

const imageLimit = `每条消息最多 ${CHAT_LIMITS.maxImages} 张图片（含评论）`;

function AddImages({ add, disabled, hint, children }: { add: (files: File[]) => void; disabled: boolean; hint?: string; children?: ReactNode }) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <ChatButton label="添加图片" hint={hint} disabled={disabled} onClick={() => picker.current?.click()}>
        {children ?? <Plus size={18} />}
      </ChatButton>
      <input type="file" multiple accept="image/*" ref={picker} hidden onChange={e => {
        const selected = Array.from(e.target.files ?? []);
        e.target.value = "";
        if (selected.length) add(selected);
      }} />
    </>
  );
}

function useGrowingInput(text: string) {
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }, [text]);
  return input;
}

export function CloverChatColumn(props: CloverChatColumnProps) {
  const { agent, loggedIn, login, onCollapse, onLocate } = props;
  const { pending, busy, connection, queue } = agent;
  const [draft, setDraft] = useState(agent.composerDraft);
  const [sending, setSending] = useState(false);
  const [queueEditing, setQueueEditing] = useState(false);
  const { text, files, quotes = [] } = draft;
  const input = useGrowingInput(text);
  const update = (change: Partial<typeof draft>) => {
    const next = { ...draft, ...change };
    setDraft(next);
    agent.setComposerDraft(next);
  };
  const totalImages = pending.reduce((count, c) => count + c.images.length, files.length);
  const full = totalImages >= CHAT_LIMITS.maxImages;
  const addImages = (incoming: File[]) => {
    if (sending) return;
    const added: File[] = [];
    for (const file of incoming) {
      if (totalImages + added.length >= CHAT_LIMITS.maxImages) {
        notify.fail(imageLimit);
        break;
      }
      const { rejected } = screenImages(0, [file]);
      if (rejected.length) notify.fail(rejected[0]);
      else added.push(file);
    }
    if (added.length) update({ files: [...files, ...added] });
  };
  const { dragging, handlers } = useImageDrop(addImages);
  const imageMode = agent.model === IMAGE_MODEL;
  const added = useRef<File | null>(null);
  useLayoutEffect(() => {
    const item = props.discussion;
    if (!item || added.current === item.image || sending) return;
    added.current = item.image;
    const { rejected } = screenImages(0, [item.image]);
    if (full || rejected.length) notify.fail(full ? imageLimit : rejected[0]);
    else {
      update({ text: [text, item.caption].filter(Boolean).join("\n"), files: [...files, item.image] });
      input.current?.focus();
    }
    props.onDiscussionAdded?.();
  });
  const queueing = busy || queue.paused || queue.awaitingDecision || queue.items.length > 0;
  const problem = queue.items.length >= QUEUE_LIMIT ? `每个对话最多排队 ${QUEUE_LIMIT} 条消息`
    : imageMode && (pending.length || quotes.length || files.length) ? "文生图仅支持文字，切换对话模型可一并发送附件"
    : imageMode && text.length > 2000 ? "文生图描述限 2000 字"
    : text.length > CHAT_LIMITS.maxTextLength ? `最多输入 ${CHAT_LIMITS.maxTextLength} 字`
    : totalImages > CHAT_LIMITS.maxImages ? imageLimit
    : pending.length > CHAT_LIMITS.maxComments ? `每条消息最多 ${CHAT_LIMITS.maxComments} 条评论`
    : pending.some(c => !c.text.trim() && !c.images.length) ? "请补充或移除空白评论" : "";
  const inputCount = pending.length + files.length + quotes.length + Number(!!text.trim());
  const intent = sendIntent({ loggedIn, connection: queueing ? "online" : connection, pending: inputCount });
  const disabled = !!problem || sending || agent.sessions.loading || intent === "disabled";
  const sessionReason = !loggedIn ? "登录后可管理对话"
    : queue.submitting || sending ? "消息发出后可切换对话"
    : agent.sessions.loading ? "正在更新对话"
    : !agent.sessions.current ? agent.reason || "对话尚未连接" : "";
  const title = loggedIn && agent.sessions.current?.title || "设计对话";
  const send = async () => {
    if (disabled) return;
    if (intent === "login") return login();
    setSending(true);
    try {
      if (await agent.sendAll(text.trim(), files, quotes)) {
        update({ text: "", files: [], quotes: [] });
      }
    } catch {
      notify.fail("发送失败，请重试");
    } finally {
      setSending(false);
      requestAnimationFrame(() => input.current?.focus());
    }
  };
  // 主按钮随输入切换；输入框回车只发送，不能触发停止或暂停。
  const stopping = !sending && !inputCount && busy;
  const toggling = !sending && !inputCount && !busy && (queue.paused || queue.items.length > 0);
  const sendLabel = queueing && inputCount ? "加入队列" : "发送";
  const primary = stopping ? {
    label: "停止生成",
    disabled: connection !== "online" && !agent.drafting,
    onClick: agent.cancel,
    icon: <Square size={12} fill="currentColor" />,
  } : toggling ? {
    label: queue.paused ? "恢复队列" : "暂停队列",
    hint: queueEditing ? "请先保存或取消编辑" : undefined,
    disabled: queueEditing,
    onClick: () => queue.setPaused(!queue.paused),
    icon: queue.paused ? <Play size={15} fill="currentColor" /> : <Pause size={15} fill="currentColor" />,
  } : {
    label: sendLabel,
    hint: problem || (sending ? "正在发送" : !loggedIn ? "登录后发送" : !queueing && connection !== "online"
      ? CONNECTION_LABELS[connection] : disabled ? "请输入消息" : sendLabel),
    disabled,
    shortcut: !disabled && loggedIn ? "Enter" : undefined,
    onClick: send,
    icon: sending ? <Loader2 size={15} className="animate-spin" /> : queueing && inputCount ? <ListPlus size={17} /> : <ArrowUp size={18} />,
  };

  return (
    <section className="clover-column" aria-label="设计对话" onKeyDown={e => {
      // 对话区保留自己的键盘语义，不触发画布删除、移动等快捷键。
      e.stopPropagation();
      if (!e.currentTarget.contains(e.target as Node)) return;
      if (e.key === "Escape" && !e.defaultPrevented && !e.nativeEvent.isComposing) onCollapse?.();
    }}>
      <header className="clover-head">
        {props.renderProjectMenu?.({
          triggerTitle: title,
          history: <SessionList sessions={agent.sessions} reason={sessionReason} />,
        }) ?? <h2>{title}</h2>}
        <span className="clover-status" data-state={connection} role="status">
          <i aria-hidden="true" />{loggedIn ? CONNECTION_LABELS[connection] : "未登录"}
        </span>
        <NewSession sessions={agent.sessions} reason={sessionReason} />
        {onCollapse && <ChatButton label="收起对话栏" onClick={onCollapse}><PanelLeftClose size={17} /></ChatButton>}
      </header>
      <ChatThread agent={agent} onLocate={onLocate} renderStyles={props.renderStyles} onPreviewStyle={props.onPreviewStyle}
        onSelect={suggestion => {
          if (sending) return;
          update({ text: text.trim() ? `${text}\n${suggestion}` : suggestion });
          input.current?.focus();
        }} />
      {!sending && <QuoteSelection disabled={quotes.length >= 10} onAdd={quote => {
        update({ quotes: [...quotes, quote] });
      }} />}
      <footer className="clover-footer">
        {agent.discardOpening && <button type="button" className="clover-link-button" onClick={agent.discardOpening}>放弃未发出的请求</button>}
        {agent.replacement && <div className="clover-proposal clover-draft-proposal">
          <strong>新户型草稿 · 尚未替换当前布局</strong>
          <PlanThumbnail design={agent.replacement.design} label="新户型平面预览" />
          <div className="clover-decision">
            <button type="button" className="clover-ghost-button" onClick={agent.replacement.dismiss}>保留当前</button>
            <button type="button" className="clover-primary-button" onClick={props.onReplaceDraft}>使用生成稿</button>
          </div>
        </div>}
        <MessageQueue queue={queue} active={busy || queue.paused} hideToggle={toggling} onEditingChange={setQueueEditing} />
        <ConnectionNote {...props} />
        {imageMode && !problem && <p className="clover-note">文生图 · 发送将消耗图片生成额度</p>}
        {problem && <p className="clover-problem" role="alert">{problem}</p>}
        <fieldset className="clover-composer" aria-label="发送消息" {...handlers}>
          {dragging && <DropHint />}
          <fieldset className="clover-input-area" disabled={sending}>
          {pending.length > 0 && <p className="clover-pending-count" role="status">{pending.length} 条评论待发送</p>}
          {(pending.length > 0 || files.length > 0 || quotes.length > 0) && (
            <div className="clover-attachments">
              <PendingComments {...props} />
              <PendingQuotes quotes={quotes} onChange={next => update({ quotes: next })} />
              <Images images={files} onRemove={index => update({ files: files.filter((_, i) => index !== i) })} />
            </div>
          )}
          <textarea ref={input} className="clover-input" aria-label="输入消息" rows={2} value={text}
            placeholder={imageMode ? "描述要生成的设计图…" : queueing ? "补充要求，加入队列…" : pending.length || quotes.length ? "补充说明…" : "描述你想调整的地方…"}
            onChange={e => update({ text: e.target.value })}
            onKeyDown={e => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              if (inputCount) void send();
            }} />
          {text.length >= CHAT_LIMITS.maxTextLength * 0.9 && <span className="clover-char-count">{text.length}/{CHAT_LIMITS.maxTextLength}</span>}
          </fieldset>
          <div className="clover-composer-bar">
            <AddImages add={addImages} disabled={full || sending} hint={full ? imageLimit : undefined} />
            {props.onSelectObject && (
              <ChatButton label="选择" hint={props.selectionActive ? "关闭选择" : "开启选择"}
                className="clover-select-tool" aria-pressed={!!props.selectionActive} onClick={props.onSelectObject}>
                <MousePointer2 size={16} strokeWidth={1.75} /><span>选择</span>
              </ChatButton>
            )}
            {props.composerTools}
            <ChatModelMenu value={agent.model} onChange={agent.setModel} disabled={busy || sending || agent.sessions.loading} />
            <div className="clover-submit">
              <ChatButton className="clover-send" label={primary.label} hint={primary.hint}
                disabled={primary.disabled} onClick={primary.onClick} shortcut={primary.shortcut}>
                {primary.icon}
              </ChatButton>
            </div>
          </div>
        </fieldset>
      </footer>
    </section>
  );
}

interface CommentComposerProps {
  agent: CloverAgent;
  inline?: boolean;
  onStart?: () => void;
  onEdit?: () => void;
  onCancel?: () => void;
  onConfirm?: () => void;
  children?: ReactNode;
}

export function CommentComposer({ agent, inline, onStart, onEdit, onCancel, onConfirm, children }: CommentComposerProps) {
  const { draft, pending, composerDraft } = agent;
  const expanded = !!children;
  const input = useGrowingInput(expanded ? "" : draft?.text ?? "");
  const images = draft?.images ?? [];
  const available = CHAT_LIMITS.maxImages - pending.reduce((n, c) => n + c.images.length, composerDraft.files.length);
  const remaining = Math.max(0, available - images.length);
  const full = images.length >= COMMENT_LIMITS.maxImages;

  // 选择本身不抢焦点、不创建草稿。首次粘贴、拖图或输入可能和建草稿发生于同一帧。
  const deferred = useRef<string | File[] | null>(null);
  const change = (value: string | File[]) => {
    if (!draft) {
      deferred.current = value;
      onStart?.();
    } else if (typeof value === "string") agent.setDraftText(value);
    else agent.addDraftImages(value);
  };
  useLayoutEffect(() => {
    if (!draft || deferred.current === null) return;
    const value = deferred.current;
    deferred.current = null;
    if (typeof value === "string") agent.setDraftText(value);
    else agent.addDraftImages(value);
  }, [agent, draft]);

  const addImages = (files: File[]) => {
    if (files.length > remaining) notify.fail(imageLimit);
    if (remaining > 0) change(files.slice(0, remaining));
  };
  const { handlers, dragging } = useImageDrop(addImages);
  if (!draft && !inline) return null;
  const problem = pending.length >= CHAT_LIMITS.maxComments ? "请先发送已有评论" : images.length > available ? imageLimit : "";
  const canConfirm = !problem && !!(draft?.text.trim() || images.length);
  const confirm = () => {
    if (!canConfirm) return;
    agent.confirmDraft();
    onConfirm?.();
  };
  const cancel = () => { agent.cancelDraft(); onCancel?.(); };
  const toggle = onEdit && (
    <ChatButton label={expanded ? "收起编辑" : "展开编辑"} aria-expanded={expanded} onClick={onEdit}>
      <SlidersHorizontal size={16} />
    </ChatButton>
  );

  // 展开时原位切换到操作条；草稿和附图仍由同一会话持有。
  if (expanded) return <>{toggle}{children}</>;

  const actions = (
    <>
      <AddImages add={addImages} disabled={!remaining || full}
        hint={!remaining ? imageLimit : full ? `一条评论最多 ${COMMENT_LIMITS.maxImages} 张图片` : undefined}>
        <ImagePlus size={16} />
      </AddImages>
      <ChatButton className="clover-send" label="确认评论" hint="加入评论" shortcut="Enter" disabled={!canConfirm} onClick={confirm}>
        <ArrowUp size={15} />
      </ChatButton>
    </>
  );

  return (
    <div className="comment-composer" role="group" aria-label={draft ? `添加评论：${draft.targetLabel}` : "添加评论"}>
      <div className="comment-input-row" {...handlers}>
        {toggle}
        <textarea ref={input} aria-label="评论内容" rows={1} value={draft?.text ?? ""}
          placeholder="添加评论…" maxLength={COMMENT_LIMITS.maxTextLength}
          onFocus={() => { if (!draft) onStart?.(); }}
          onChange={e => change(e.target.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Escape") { e.stopPropagation(); cancel(); }
            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); confirm(); }
          }} />
        {actions}
        {dragging && <DropHint />}
      </div>
      {images.length > 0 && <div className="clover-attachments">
        <Images images={images} onRemove={index => agent.removeDraftImage(images[index].id)} />
      </div>}
      {problem && <p role="alert" className="clover-problem">{problem}</p>}
    </div>
  );
}
