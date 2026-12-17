import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MessageSquarePlus, Quote, X } from "lucide-react";
import { notify } from "@/lib/notify";
import type { ReplyQuote } from "../model/protocol";
import { ChatButton } from "./chat-controls";
import "./chat-quotes.css";

type Excerpt = Pick<ReplyQuote, "messageId" | "text"> & { range: Range; viewport: Element };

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
  return text ? { messageId, text, range, viewport } : null;
}

function placeButton(button: HTMLButtonElement, { range, viewport }: Excerpt) {
  const bounds = viewport.getBoundingClientRect();
  const lines = Array.from(range.getClientRects()).filter(rect => rect.width && rect.height &&
    rect.top < bounds.bottom && rect.bottom > bounds.top && rect.left < bounds.right && rect.right > bounds.left);
  const first = lines[0];
  const last = lines[lines.length - 1];
  button.hidden = !first;
  if (!first) return;
  const gap = 6;
  const { offsetWidth: width, offsetHeight: height } = button;
  const above = first.top - height - gap;
  const below = last.bottom + gap;
  const flip = above < bounds.top && below + height <= bounds.bottom;
  const anchor = flip ? last : first;
  const x = anchor.left + (anchor.width - width) / 2;
  button.style.left = `${Math.max(bounds.left + gap, Math.min(x, bounds.right - width - gap))}px`;
  button.style.top = `${Math.max(gap, Math.min(flip ? below : above, window.innerHeight - height - gap))}px`;
}

export function QuoteSelection({ onAdd }: { onAdd: (quote: ReplyQuote) => void }) {
  const [excerpt, setExcerpt] = useState<Excerpt | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const select = () => setExcerpt(selectedExcerpt());
    document.addEventListener("selectionchange", select);
    return () => document.removeEventListener("selectionchange", select);
  }, []);
  useLayoutEffect(() => {
    if (!excerpt || !button.current) return;
    const el = button.current;
    const position = () => placeButton(el, excerpt);
    const dismiss = (event: PointerEvent) => {
      if (!el.contains(event.target as Node)) setExcerpt(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      setExcerpt(null);
    };
    position();
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("keydown", escape, true);
    document.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
    };
  }, [excerpt]);

  if (!excerpt) return null;
  const add = () => {
    const { messageId, text } = excerpt;
    if (text.length > 2000) return notify.fail("每段引用最多 2000 字，请缩短选区");
    onAdd({ id: crypto.randomUUID(), messageId, text, comment: "" });
    setExcerpt(null);
    document.getSelection()?.removeAllRanges();
  };
  return createPortal(
    <button ref={button} type="button" className="clover-quote-add"
      onPointerDown={event => event.preventDefault()} onClick={add}>
      <MessageSquarePlus size={14} aria-hidden="true" />添加到会话
    </button>,
    document.body,
  );
}

function QuoteText({ text }: { text: string }) {
  return <blockquote><Quote size={13} aria-hidden="true" /><span>{text}</span></blockquote>;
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
