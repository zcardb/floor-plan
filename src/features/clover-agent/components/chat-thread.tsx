import { lazy, memo, Suspense, useCallback, useLayoutEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown, ArrowUpLeft, Armchair, Camera, Check, ChevronRight, CircleAlert, Copy, Loader2, MapPin,
  PackageOpen, Pencil, PencilRuler, RotateCcw, Route, X,
} from "lucide-react";
import { AiIcon } from "@/components/ai-icon/ai-icon";
import { ErrorBoundary } from "@/components/error-boundary/error-boundary";
import { Textarea } from "@/components/ui/textarea";
import { useCostDesign } from "@/contexts/account-costs/cost-defaults-context";
import { costBreakdown } from "@/lib/floor-plan/cost-breakdown";
import { layoutIssues } from "@/lib/floor-plan/layout-rules";
import { yuanPrecise } from "@/lib/floor-plan/money";
import type { Design } from "@/lib/floor-plan/types";
import { notify } from "@/lib/notify";
import type { CloverAgent } from "../hooks/use-clover-agent";
import type { ChatMessage } from "../model/chat";
import { IMAGE_MODEL } from "../model/models";
import type { CommentPayload } from "../model/protocol";
import { ChatButton, Images } from "./chat-controls";
import { SentQuotes } from "./chat-quotes";
import "./chat-redraft.css";

const ChatMarkdown = lazy(() => import("./chat-markdown"));

const suggestions = [
  { icon: Route, label: "检查户型动线", text: "帮我检查当前户型的动线，找出通行不便的地方，给出调整建议。" },
  { icon: Armchair, label: "优化客厅布局", text: "帮我优化客厅的家具摆放，兼顾日常活动和会客。" },
  { icon: PackageOpen, label: "规划更多收纳", text: "在不影响采光和通行的前提下，哪里还可以增加收纳空间？" },
];

function Starters({ onSelect }: { onSelect: (text: string) => void }) {
  return (
    <div className="clover-starters">
      <AiIcon size={24} />
      <h3>你好，我是小筑</h3>
      {suggestions.map(({ icon: Icon, label, text }) => (
        <button key={label} type="button" onClick={() => onSelect(text)}>
          <Icon size={16} />
          {label}
          <ArrowUpLeft size={14} />
        </button>
      ))}
    </div>
  );
}

function CopyMessage({ text }: { text: string }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      notify.success("已复制");
    } catch {
      notify.fail("复制失败，请选中文字后手动复制");
    }
  };
  return <ChatButton label="复制消息" onClick={copy}><Copy size={14} /></ChatButton>;
}

function ToolMessage({ message, expanded, onToggle }: { message: ChatMessage; expanded?: boolean; onToggle: (open: boolean) => void }) {
  const { title, text, status } = message;
  const icon = status === "running" ? <Loader2 size={14} className="animate-spin" aria-label="运行中" />
    : status === "failed" ? <CircleAlert size={14} aria-label="失败" />
    : status === "cancelled" ? <X size={14} aria-label="已停止" />
    : <Check size={14} aria-label="已完成" />;
  const progress = status === "running" ? "执行中" : status === "failed" ? "执行失败" : status === "cancelled" ? "已停止" : "已完成";
  return (
    <details className="clover-tool" data-status={status} open={expanded ?? status === "failed"}
      onToggle={event => onToggle(event.currentTarget.open)}>
      <summary>{icon}<span>处理过程</span><span>{title || "工具调用"}</span><ChevronRight size={13} /></summary>
      <p>{text || progress}</p>
    </details>
  );
}

export interface StylePreviewProps {
  renderStyles?: { id: string; name: string }[];
  onPreviewStyle?: (styleId?: string) => void;
}

interface Context extends StylePreviewProps {
  agent: CloverAgent;
  onLocate?: (id: string) => void;
}

function StylePreviews({ renderStyles = [], onPreviewStyle, messages, index }: StylePreviewProps & {
  messages: ChatMessage[]; index: number;
}) {
  if (!onPreviewStyle || messages[index].status !== "succeeded") return null;
  const text = messages[index].text;
  // 只接受当前目录中的实际名称。例如「北欧原木」不能同时匹配「北欧」和「原木」。
  const hits = renderStyles.flatMap(({ name, id }) => {
    const start = text.indexOf(name);
    return id && name.trim() && start >= 0 ? [{ name, id, start }] : [];
  }).sort((a, b) => a.start - b.start || b.name.length - a.name.length);
  const choices: typeof hits = [];
  let end = 0;
  for (const hit of hits) {
    if (hit.start < end || choices.some(item => item.id === hit.id)) continue;
    choices.push(hit);
    end = hit.start + hit.name.length;
    if (choices.length === 3) break;
  }
  if (choices.length) return choices.map(({ id, name }) => (
    <button key={id} type="button" className="clover-link-button" aria-label={`预览效果：${name}`}
      onClick={() => onPreviewStyle(id)}>
      <Camera size={14} aria-hidden="true" />预览{name}
    </button>
  ));
  let user = index - 1;
  while (user >= 0 && messages[user].role !== "user") user--;
  const request = messages[user];
  const prompt = [text, request?.text, ...(request?.comments?.map(c => c.text) ?? []),
    ...(request?.quotes?.map(q => q.comment) ?? [])].join("\n");
  return /效果图|渲染图|渲染效果/.test(prompt) ? (
    <button type="button" className="clover-link-button" aria-label="预览效果" onClick={() => onPreviewStyle()}>
      <Camera size={14} aria-hidden="true" />预览效果
    </button>
  ) : null;
}

function SentComment({ comment, agent, onLocate }: Context & { comment: CommentPayload }) {
  const live = agent.comments.find(c => c.id === comment.id);
  const resolved = live?.phase === "resolved";
  const orphaned = live ? !live.alive : comment.orphaned;
  return (
    <div className="clover-reference">
      <div className="clover-reference-head">
        <span className="clover-pin-number">{comment.number}</span>
        <strong>{comment.targetLabel}</strong>
        {orphaned ? <span className="clover-orphan-tag">对象已不存在</span> : live && onLocate && (
          <ChatButton label={`定位评论 ${comment.number}`} onClick={() => onLocate(comment.id)}><MapPin size={14} /></ChatButton>
        )}
        {resolved ? <span>已解决</span> : live && !orphaned && (
          <ChatButton label={`标记评论 ${comment.number} 为已解决`} disabled={agent.connection !== "online" || agent.busy}
            onClick={() => agent.resolve(comment.id)}><Check size={15} /></ChatButton>
        )}
      </div>
      {comment.text && <p>{comment.text}</p>}
      <Images images={comment.imageUrls} />
    </div>
  );
}

const ProposalImpact = memo(function ProposalImpact({ before, after }: { before: Design; after: Design }) {
  const original = costBreakdown(useCostDesign(before));
  const proposed = costBreakdown(useCostDesign(after));
  const delta = Math.round((proposed.total - original.total) * 100) / 100;
  return (
    <dl className="clover-impact">
      <dt>家具件数</dt><dd>{before.furniture.length} → {after.furniture.length}</dd>
      <dt>布局问题</dt><dd>{layoutIssues(before).issues.length} → {layoutIssues(after).issues.length}</dd>
      <dt>已定价小计</dt><dd>{yuanPrecise(proposed.total)}（{delta ? (delta > 0 ? "+" : "−") + yuanPrecise(Math.abs(delta)) : "不变"}）</dd>
      {!!(original.unpriced || proposed.unpriced) && <><dt>未定价项</dt><dd>{original.unpriced} → {proposed.unpriced}</dd></>}
    </dl>
  );
});

function Proposal({ message, agent }: { message: ChatMessage; agent: CloverAgent }) {
  const { id, title, status, text } = message;
  const review = agent.review?.actionId === id ? agent.review : null;
  const lines = text.split("\n");
  const locatable = review?.focus && review.targets.length === lines.length;
  const done = status === "succeeded" ? "已应用" : status === "failed" ? "未能应用" : "未应用";
  return (
    <div className="clover-proposal" data-status={status}>
      <strong><PencilRuler size={15} />{title || "方案修改"}</strong>
      {locatable ? <div className="clover-change-list">
        {lines.map((line, index) => <button type="button" key={index} onClick={() => review.focus?.(index)}
          aria-label={"定位修改：" + line}>
          {line}<MapPin size={13} aria-hidden="true" />
        </button>)}
      </div> : <p>{text}</p>}
      {review?.after && <ProposalImpact before={review.before} after={review.after} />}
      {review?.failure && <p className="clover-problem" role="alert">{review.failure}</p>}
      {!!review?.removals && <p className="clover-problem">包含删除 {review.removals} 件家具</p>}
      {status === "running" ? (
        <div className="clover-decision">
          {review?.after && <button type="button" className="clover-ghost-button"
            onClick={() => review.setMode(review.mode === "after" ? "before" : "after")}>
            {review.mode === "after" ? "看原方案" : "预览修改"}
          </button>}
          <button type="button" className="clover-ghost-button" disabled={agent.connection !== "online"} onClick={() => agent.confirm(id, false)}>拒绝</button>
          <button type="button" className="clover-primary-button" disabled={!!review?.failure || agent.connection !== "online"}
            onClick={() => agent.confirm(id, true)}>{review?.removals ? "确认删除并应用" : "应用修改"}</button>
        </div>
      ) : <span>{done}</span>}
    </div>
  );
}

type RedraftProps = {
  agent: CloverAgent;
  message: ChatMessage;
  edited?: string;
  edit: (text?: string) => void;
};

export function RedraftEditor({ agent, message, edited, edit }: RedraftProps) {
  if (edited === undefined) return (
    <button type="button" className="clover-adjust" onClick={event => {
      const bubble = event.currentTarget.parentElement;
      edit(message.text);
      // 滚动回到虚拟列表中的编辑行时不抢焦点，只在主动点击时聚焦。
      requestAnimationFrame(() => bubble?.querySelector("textarea")?.focus());
    }}>
      <Pencil size={13} aria-hidden="true" />调整要求
    </button>
  );
  const { queue } = agent;
  const problem = edited.length > 2000 ? "调整要求最多 2,000 字" : !edited.trim() ? "请填写调整要求" : "";
  const blocked = agent.connection !== "online" ? "请等待重新连接"
    : agent.busy || agent.drafting || queue.submitting ? "请等待当前回复结束"
    : queue.awaitingDecision || agent.review || agent.replacement ? "请先处理待确认的提案"
    : queue.items.length ? "请先处理等待队列"
    : agent.model === IMAGE_MODEL ? "请选择对话模型重新生成户型"
    : !agent.redraft ? "当前无法重新生成" : "";
  const submit = () => {
    if (!problem && !blocked && agent.redraft?.(message.id, edited.trim())) edit();
  };
  return (
    <div className="clover-redraft">
      <Textarea value={edited} aria-label="调整要求" rows={4} onChange={event => edit(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); edit(); }
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.repeat) { event.preventDefault(); submit(); }
        }} />
      {(problem || blocked) && <p role="status">{problem || blocked}</p>}
      <div>
        <span>{edited.length} / 2000</span>
        <button type="button" className="clover-ghost-button" onClick={() => edit()}>取消</button>
        <button type="button" className="clover-primary-button" disabled={!!problem || !!blocked} onClick={submit}>
          <RotateCcw size={13} aria-hidden="true" />重新生成
        </button>
      </div>
    </div>
  );
}

function Message({ message, agent, onLocate, index, edit, edited, ...preview }: Context & RedraftProps & { index: number }) {
  const { role, text, status } = message;
  switch (role) {
    case "user":
      return (
        <article className="clover-user" aria-label="我">
          <SentQuotes quotes={message.quotes ?? []} />
          {message.comments?.map(c => <SentComment key={c.id} comment={c} agent={agent} onLocate={onLocate} />)}
          <Images images={message.images} />
          {text && edited === undefined && <p>{text}</p>}
          {text && edited === undefined && <CopyMessage text={text} />}
          {message.draft === true && <RedraftEditor agent={agent} message={message} edited={edited} edit={edit} />}
        </article>
      );
    case "assistant":
      if (message.images?.length) {
        const src = message.images[0];
        return <article className="clover-assistant" aria-label="小筑">
          <a href={src} target="_blank" rel="noreferrer">
            <img src={src} alt="查看生成的设计图" referrerPolicy="no-referrer" className="rounded-md w-full aspect-[4/3] object-contain" />
          </a>
        </article>;
      }
      return text ? (
        <article className="clover-assistant" aria-label="小筑" data-message-id={message.id}>
          <div className="clover-markdown">
            <ErrorBoundary fallback={<p className="whitespace-pre-wrap">{text}</p>}>
              <Suspense fallback={<p>{text}</p>}><ChatMarkdown text={text} /></Suspense>
            </ErrorBoundary>
          </div>
          {status !== "running" && <div className="clover-reply-actions">
            <CopyMessage text={text} />
            <StylePreviews {...preview} messages={agent.messages} index={index} />
          </div>}
        </article>
      ) : null;
    case "proposal": return <Proposal message={message} agent={agent} />;
    case "notice": return <p className="clover-notice">{text}</p>;
    case "error":
      return (
        <div role="alert" className="clover-error">
          <CircleAlert size={14} />
          <span>{text}</span>
          {message.retryable && (
            <button type="button" className="clover-link-button" disabled={agent.busy || agent.connection !== "online"}
              onClick={() => agent.retryTurn(message.id)}><RotateCcw size={13} />重试</button>
          )}
        </div>
      );
  }
}

/** 使用持久消息 ID 做锚点。prepend 和流式增高交由同一套测量处理，避免再次手动补偿滚动偏移。 */
const Transcript = memo(function Transcript({ agent, onLocate, ...preview }: Context) {
  const viewport = useRef<HTMLDivElement>(null);
  const { messages, busy, hasOlder, loadingOlder, loadOlder } = agent;
  const [following, setFollowing] = useState(true);
  const [expanded, setExpanded] = useState(new Map<string, boolean>());
  const [redrafts, setRedrafts] = useState(new Map<string, string>());
  const previousTop = useRef(0);
  const getItemKey = useCallback((index: number) => messages[index].id, [messages]);
  const list = useVirtualizer({
    count: messages.length,
    getScrollElement: () => viewport.current,
    getItemKey,
    estimateSize: index => messages[index].role === "assistant" ? 110 : 64,
    initialRect: { width: 340, height: 600 },
    anchorTo: "end",
    followOnAppend: true,
    scrollEndThreshold: 32,
    overscan: 5,
    paddingStart: hasOlder ? 44 : 12,
  });
  const last = messages[messages.length - 1];
  const latestUser = last.role === "user" ? last.id : null;
  const waiting = busy && agent.connection === "online" &&
    !messages.some(m => m.role === "proposal" && m.status === "running") &&
    !(last.role === "tool" && last.status === "running");

  useLayoutEffect(() => {
    if (latestUser) list.scrollToEnd();
  }, [latestUser, list]);
  useLayoutEffect(() => {
    // 输入框增高、侧栏变化会改变可视高度；只有在跟随期间才重新到底。
    if (!following || !viewport.current) return;
    list.scrollToEnd();
    const observer = new ResizeObserver(() => list.scrollToEnd());
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, [following, list]);

  return (
    <>
      <div className="clover-messages" ref={viewport} role="log" aria-label="对话记录" aria-live="off"
        onScroll={e => {
          // React 的元素滚动回调可能早于虚拟列表的原生监听，读取本次事件的实际位置。
          const { scrollTop: top, scrollHeight, clientHeight } = e.currentTarget;
          const up = top < previousTop.current;
          previousTop.current = top;
          setFollowing(scrollHeight - top - clientHeight <= 32);
          if (up && top < 80 && hasOlder && !loadingOlder) loadOlder();
        }}>
        <div className="clover-transcript" style={{ height: list.getTotalSize() }}>
          {hasOlder && (
            <button className="clover-older" type="button" disabled={loadingOlder} onClick={loadOlder}>
              {loadingOlder ? <><Loader2 size={14} className="animate-spin" />正在加载…</> : "加载更早的消息"}
            </button>
          )}
          {list.getVirtualItems().map(row => {
            const message = messages[row.index];
            return (
              <div key={row.key} className="clover-row" ref={list.measureElement} data-index={row.index}
                style={{ transform: `translateY(${row.start}px)` }}>
                {message.role === "tool" ? (
                  <ToolMessage message={message} expanded={expanded.get(message.id)}
                    onToggle={open => setExpanded(prev => new Map(prev).set(message.id, open))} />
                ) : <Message message={message} agent={agent} onLocate={onLocate} index={row.index} {...preview}
                  edited={redrafts.get(message.id)} edit={text => setRedrafts(previous => {
                    const next = new Map(previous);
                    if (text === undefined) next.delete(message.id);
                    else next.set(message.id, text);
                    return next;
                  })} />}
                {waiting && row.index === messages.length - 1 && (
                  <div className="clover-waiting" role="status">
                    <Loader2 size={14} className="animate-spin" />
                    {last.role === "assistant" && last.text ? "正在回复" : "正在处理"}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {!following && (
        <ChatButton className="clover-jump" label="回到最新消息" onClick={() => list.scrollToEnd()}>
          <ArrowDown size={15} />
        </ChatButton>
      )}
    </>
  );
});

export function ChatThread({ agent, onLocate, onSelect, ...preview }: Context & { onSelect: (text: string) => void }) {
  return (
    <div className="clover-thread">
      {agent.messages.length > 0 ? <Transcript agent={agent} onLocate={onLocate} {...preview} /> : (
        <div className="clover-messages">
          {agent.busy ? <div className="clover-waiting" role="status"><Loader2 size={14} className="animate-spin" />正在发送</div>
            : <Starters onSelect={onSelect} />}
        </div>
      )}
    </div>
  );
}
