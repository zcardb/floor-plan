import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MessageSquarePlus, Quote, X } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { notify } from "@/lib/notify";
import type { ReplyQuote } from "../model/protocol";
import { ChatButton } from "./chat-controls";
import "./chat-quotes.css";

type Excerpt = Pick<ReplyQuote, "messageId" | "text"> & {
  range: Range; viewport: Element; anchor: DOMRect; editing: boolean;
};

function selectedExcerpt(): Excerpt | null {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  // 检查公共祖先而非只看起点，避免跨消息或跨到工具按钮的选区。
  const node = range.commonAncestorContainer;
  const parent = node instanceof Element ? node : node.parentElement;
  const markdown = parent?.closest(".clover-assistant .clover-markdown");
  const messageId = markdown?.closest<HTMLElement>("article[data-message-id]")?.dataset.messageId;
  const viewport = markdown?.closest(".clover-messages");
  if (!messageId || !viewport) return null;
  const text = selection.toString().trim();
  return text ? {
    messageId, text, viewport, range: range.cloneRange(), anchor: range.getBoundingClientRect(), editing: false,
  } : null;
}

function positionPopup(el: HTMLDivElement, { range, viewport, editing, anchor }: Excerpt) {
  const bounds = viewport.getBoundingClientRect();
  const screen = window.visualViewport;
  const gap = 6;
  const left = Math.max(bounds.left, screen?.offsetLeft ?? 0) + gap;
  const right = Math.min(bounds.right, screen ? screen.offsetLeft + screen.width : window.innerWidth) - gap;
  const top = (screen?.offsetTop ?? 0) + gap;
  const bottom = (screen ? screen.offsetTop + screen.height : window.innerHeight) - gap;
  const lines = Array.from(range.getClientRects()).filter(rect => rect.width && rect.height &&
    rect.top < bounds.bottom && rect.bottom > bounds.top && rect.left < bounds.right && rect.right > bounds.left);
  // 输入时移动端软键盘可能把原文推出可视区，保留评论框和已输入的内容。
  el.hidden = !editing && !lines.length;
  if (el.hidden) return;
  const first = lines[0] ?? anchor;
  const last = lines[lines.length - 1] ?? anchor;
  el.style.maxWidth = `${Math.max(0, right - left)}px`;
  el.style.maxHeight = `${Math.max(0, bottom - top)}px`;
  const { offsetWidth: width, offsetHeight: height } = el;
  const above = first.top - height - gap;
  const below = last.bottom + gap;
  const flip = above < Math.max(top, bounds.top) && below + height <= bottom;
  const rect = flip ? last : first;
  const x = rect.left + (rect.width - width) / 2;
  el.style.left = `${Math.max(left, Math.min(x, right - width))}px`;
  el.style.top = `${Math.max(top, Math.min(flip ? below : above, bottom - height))}px`;
}

export function QuoteSelection({ onAdd, disabled }: { onAdd: (quote: ReplyQuote) => void; disabled?: boolean }) {
  const [excerpt, setExcerpt] = useState<Excerpt | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  const editing = !!excerpt?.editing;
  useLayoutEffect(() => {
    if (editing) return;
    const select = () => setExcerpt(selectedExcerpt());
    document.addEventListener("selectionchange", select);
    return () => document.removeEventListener("selectionchange", select);
  }, [editing]);
  useLayoutEffect(() => {
    if (!excerpt || !popup.current) return;
    const el = popup.current;
    const position = () => positionPopup(el, excerpt);
    const dismiss = (event: PointerEvent) => {
      if (!el.contains(event.target as Node)) setExcerpt(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      setExcerpt(null);
    };
    position();
    if (excerpt.editing) el.querySelector("textarea")?.focus({ preventScroll: true });
    const resize = new ResizeObserver(position);
    resize.observe(excerpt.viewport);
    resize.observe(el);
    window.visualViewport?.addEventListener("resize", position);
    window.visualViewport?.addEventListener("scroll", position);
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("keydown", escape, true);
    document.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    return () => {
      resize.disconnect();
      window.visualViewport?.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("scroll", position);
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
    };
  }, [excerpt]);

  if (!excerpt) return null;
  const { messageId, text } = excerpt;
  const start = () => {
    if (disabled) return notify.fail("一条消息最多引用 10 段内容");
    if (text.length > 2000) return notify.fail("每段引用最多 2000 字，请缩短选区");
    setExcerpt({ ...excerpt, editing: true });
  };
  const add = (comment: string) => {
    if (disabled) return notify.fail("一条消息最多引用 10 段内容");
    onAdd({ id: crypto.randomUUID(), messageId, text, comment });
    setExcerpt(null);
    document.getSelection()?.removeAllRanges();
  };
  return createPortal(
    <div ref={popup} className="clover-quote-popup" onKeyDown={event => event.stopPropagation()}>
      {editing ? <QuoteEditor text={text} onConfirm={add} onCancel={() => setExcerpt(null)} /> : (
        <button type="button" className="clover-quote-add" aria-haspopup="dialog"
          onPointerDown={event => event.preventDefault()} onClick={start}>
          <MessageSquarePlus size={14} aria-hidden="true" />添加到会话
        </button>
      )}
    </div>,
    document.body,
  );
}

function QuoteText({ text }: { text: string }) {
  return <blockquote><Quote size={13} aria-hidden="true" /><span>{text}</span></blockquote>;
}

export function QuoteEditor({ text, onConfirm, onCancel }: {
  text: string; onConfirm: (comment: string) => void; onCancel: () => void;
}) {
  const [comment, setComment] = useState("");
  return (
    <div className="clover-quote-editor clover-quotes" role="dialog" aria-label="引用回复">
      <QuoteText text={text} />
      <Textarea aria-label="引用评论" placeholder="添加评论（可选）" rows={2} maxLength={1000}
        value={comment} onChange={event => setComment(event.target.value)}
        onKeyDown={event => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          if (!event.repeat) onConfirm(comment.trim());
        }} />
      <div className="clover-quote-actions">
        <button type="button" className="clover-ghost-button" onClick={onCancel}>取消</button>
        <button type="button" className="clover-primary-button" onClick={() => onConfirm(comment.trim())}>确认添加</button>
      </div>
    </div>
  );
}

export function PendingQuotes({ quotes, onChange }: {
  quotes: ReplyQuote[];
  onChange: (quotes: ReplyQuote[]) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const count = useRef(0);
  useLayoutEffect(() => {
    if (quotes.length > count.current) list.current?.lastElementChild?.scrollIntoView({ block: "nearest" });
    count.current = quotes.length;
  }, [quotes.length]);
  if (!quotes.length) return null;
  return (
    <ul className="clover-pending clover-quotes" aria-label={`${quotes.length} 段引用待发送`} ref={list}>
      {quotes.map((quote, i) => (
        <li key={quote.id} className="clover-reference">
          <div className="clover-quote-row">
            <QuoteText text={quote.text} />
            <ChatButton label={`移除引用 ${i + 1}`} onClick={() => onChange(quotes.filter(q => q.id !== quote.id))}>
              <X size={14} />
            </ChatButton>
          </div>
          <textarea rows={1} aria-label={`引用 ${i + 1} 的评论`} placeholder="添加评论…" maxLength={1000}
            value={quote.comment} onChange={event => onChange(quotes.map(q =>
              q.id === quote.id ? { ...q, comment: event.currentTarget.value } : q))} />
        </li>
      ))}
    </ul>
  );
}

export function SentQuotes({ quotes }: { quotes: ReplyQuote[] }) {
  if (!quotes.length) return null;
  return (
    <ul className="clover-quotes" aria-label="引用的回复">
      {quotes.map(quote => (
        <li key={quote.id}>
          <QuoteText text={quote.text} />
          {quote.comment && <p>{quote.comment}</p>}
        </li>
      ))}
    </ul>
  );
}
