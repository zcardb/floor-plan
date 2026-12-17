import { useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import {
  ArrowUp, Check, ChevronDown, ImagePlus, Loader2, MapPin, MessageSquarePlus, PanelLeftClose, Plus, RefreshCw, SlidersHorizontal, Square, X,
} from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { notify } from "@/lib/notify";
import { CONNECTION_LABELS } from "../model/connection";
import { COMMENT_LIMITS, screenImages, sendIntent } from "../model/comments";
import { CHAT_LIMITS } from "../model/chat";
import { CHAT_MODELS, IMAGE_MODEL, findChatModel } from "../model/models";
import type { CloverAgent } from "../hooks/use-clover-agent";
import { ChatButton, DropHint, Images } from "./chat-controls";
import { ChatThread } from "./chat-thread";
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

export interface CloverChatColumnProps {
  /** 工作台传入项目切换菜单，避免对话模块依赖编辑器路由。 */
  renderProjectMenu?: (options: { triggerTitle: string; history: ReactNode }) => ReactNode;
  agent: CloverAgent;
  loggedIn: boolean;
  login: () => void;
  onCollapse?: () => void;
  onLocate?: (commentId: string) => void;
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

function ModelMenu({ agent, disabled }: { agent: CloverAgent; disabled: boolean }) {
  const selected = findChatModel(agent.model) ?? CHAT_MODELS[0];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="clover-model-trigger" aria-label={`选择模型：${selected.name}`} disabled={disabled}>
          <span>{selected.name}</span><ChevronDown size={13} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="toolbar-menu clover-model-menu" side="top" align="end" sideOffset={8} collisionPadding={12}>
        <DropdownMenuLabel className="project-menu-heading">选择模型</DropdownMenuLabel>
        {CHAT_MODELS.map(({ id, name }) => {
          const active = selected.id === id;
          return (
            <DropdownMenuItem key={id} aria-current={active || undefined} data-active={active || undefined}
              disabled={disabled} onSelect={() => agent.setModel(id)}>
              {id === IMAGE_MODEL ? name + " · 文生图" : name}
              {active && <Check size={15} aria-hidden="true" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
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
  const { pending, busy, connection } = agent;
  const [draft, setDraft] = useState(agent.composerDraft);
  const [sending, setSending] = useState(false);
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
  const problem = imageMode && (pending.length || quotes.length || files.length) ? "文生图仅支持文字，切换对话模型可一并发送附件"
    : imageMode && text.length > 2000 ? "文生图描述限 2000 字"
    : text.length > CHAT_LIMITS.maxTextLength ? `最多输入 ${CHAT_LIMITS.maxTextLength} 字`
    : totalImages > CHAT_LIMITS.maxImages ? imageLimit
    : pending.length > CHAT_LIMITS.maxComments ? `每条消息最多 ${CHAT_LIMITS.maxComments} 条评论`
    : pending.some(c => !c.text.trim() && !c.images.length) ? "请补充或移除空白评论" : "";
  const intent = sendIntent({ loggedIn, connection, pending: pending.length + files.length + quotes.length + Number(!!text.trim()) });
  const disabled = !!problem || sending || agent.sessions.loading || intent === "disabled";
  const sessionReason = !loggedIn ? "登录后可管理对话"
    : busy || sending ? "本轮回复结束或停止后可切换对话"
    : agent.sessions.loading ? "正在更新对话"
    : !agent.sessions.current ? agent.reason || "对话尚未连接" : "";
  const title = loggedIn && agent.sessions.current?.title || "设计对话";
  const send = async () => {
    if (disabled || busy) return;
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
      <ChatThread agent={agent} onLocate={onLocate} onSelect={suggestion => {
        if (sending) return;
        update({ text: text.trim() ? `${text}\n${suggestion}` : suggestion });
        input.current?.focus();
      }} />
      {!sending && <QuoteSelection onAdd={quote => {
        if (quotes.length >= 10) return notify.fail("一条消息最多引用 10 段内容");
        update({ quotes: [...quotes, quote] });
      }} />}
      <footer className="clover-footer">
        <ConnectionNote {...props} />
        {imageMode && !problem && <p className="clover-note">文生图 · 发送将消耗图片生成额度</p>}
        {problem && <p className="clover-problem" role="alert">{problem}</p>}
        <fieldset className="clover-composer" aria-label="发送消息" disabled={sending} {...handlers}>
          {dragging && <DropHint />}
          {pending.length > 0 && <p className="clover-pending-count" role="status">{pending.length} 条评论待发送</p>}
          {(pending.length > 0 || files.length > 0 || quotes.length > 0) && (
            <div className="clover-attachments">
              <PendingComments {...props} />
              <PendingQuotes quotes={quotes} onChange={next => update({ quotes: next })} />
              <Images images={files} onRemove={index => update({ files: files.filter((_, i) => index !== i) })} />
            </div>
          )}
          <textarea ref={input} className="clover-input" aria-label="输入消息" rows={2} value={text}
            placeholder={imageMode ? "描述要生成的设计图…" : pending.length || quotes.length ? "补充说明…" : "描述你想调整的地方…"}
            onChange={e => update({ text: e.target.value })}
            onKeyDown={e => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              void send();
            }} />
          {text.length >= CHAT_LIMITS.maxTextLength * 0.9 && <span className="clover-char-count">{text.length}/{CHAT_LIMITS.maxTextLength}</span>}
          <div className="clover-composer-bar">
            <AddImages add={addImages} disabled={full} hint={full ? imageLimit : undefined} />
            {props.onSelectObject && (
              <ChatButton label="评论" hint="选择画布对象" className="clover-comment-toggle" onClick={props.onSelectObject}>
                <MessageSquarePlus size={15} /><span>评论</span>
              </ChatButton>
            )}
            <ModelMenu agent={agent} disabled={busy || sending || agent.sessions.loading} />
            <div className="clover-submit">
              {busy ? (
                <ChatButton className="clover-send" label="停止生成" onClick={agent.cancel} disabled={connection !== "online"}>
                  <Square size={12} fill="currentColor" />
                </ChatButton>
              ) : (
                <ChatButton className="clover-send" label="发送" disabled={disabled} onClick={send}
                  hint={problem || (sending ? "正在发送" : !loggedIn ? "登录后发送" : connection !== "online" ? CONNECTION_LABELS[connection] : disabled ? "请输入消息" : "发送")}
                  shortcut={!disabled && loggedIn ? "Enter" : undefined}>
                  {sending ? <Loader2 size={15} className="animate-spin" /> : <ArrowUp size={18} />}
                </ChatButton>
              )}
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
  const input = useGrowingInput(draft?.text ?? "");
  const expanded = !!children;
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
        {onEdit && (
          <ChatButton label={expanded ? "收起编辑" : "展开编辑"} aria-expanded={expanded} onClick={onEdit}>
            <SlidersHorizontal size={16} />
          </ChatButton>
        )}
        <textarea ref={input} aria-label="评论内容" rows={1} value={draft?.text ?? ""}
          placeholder={expanded ? "描述这些更改…" : "添加评论…"} maxLength={COMMENT_LIMITS.maxTextLength}
          onFocus={() => { if (!draft) onStart?.(); }}
          onChange={e => change(e.target.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Escape") { e.stopPropagation(); cancel(); }
            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); confirm(); }
          }} />
        {!expanded && actions}
        {dragging && <DropHint />}
      </div>
      {images.length > 0 && <div className="clover-attachments">
        <Images images={images} onRemove={index => agent.removeDraftImage(images[index].id)} />
      </div>}
      {problem && <p role="alert" className="clover-problem">{problem}</p>}
      {children}
      {expanded && (
        <div className="comment-input-actions">
          <button type="button" aria-label="取消评论" onClick={cancel}>取消</button>
          {actions}
        </div>
      )}
    </div>
  );
}
