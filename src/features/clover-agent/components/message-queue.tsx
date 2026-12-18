import { useLayoutEffect, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Check, CornerDownLeft, ListOrdered, Loader2, Pause, Pencil, Play, X } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { notify } from "@/lib/notify";
import { queuedSummary, type QueueControls, type QueuedTurn } from "../model/message-queue";
import { IMAGE_MODEL } from "../model/models";
import { CHAT_LIMITS } from "../model/protocol";
import { ChatButton } from "./chat-controls";
import "./message-queue.css";

type Edit = { id: string; text: string };

export function QueueSteer({ queue, id, index, editing }: {
  queue: QueueControls; id: string; index: number; editing: boolean;
}) {
  const reason = queue.items[index].model === IMAGE_MODEL ? "文生图任务不支持引导发送"
    : queue.steerDisabled || (editing ? "请先保存或取消编辑" : queue.submitting ? "正在发送消息，请稍后再试" : "");
  const hint = "Steer · 立即引导发送" + (queue.awaitingDecision ? "（不应用原提案）" : "");
  return (
    <ChatButton className="clover-icon-button queue-steer" label={`立即引导发送第 ${index + 1} 条`}
      hint={reason || hint} disabled={!!reason} onClick={() => { if (!reason) queue.steer(id); }}>
      <CornerDownLeft size={15} strokeWidth={2.25} />
    </ChatButton>
  );
}

function QueueEditor({ item, index, text, change, cancel, save, steer }: {
  item: QueuedTurn;
  index: number;
  text: string;
  change: (text: string) => void;
  cancel: () => void;
  save: () => void;
  steer: ReactNode;
}) {
  const { comments, images, quotes = [] } = item.payload;
  const count = images.length + comments.reduce((n, c) => n + c.imageUrls.length, 0);
  const linked = [
    comments.length && `${comments.length} 条评论`,
    count && `${count} 张图片`,
    quotes.length && `${quotes.length} 条引用`,
  ].filter(Boolean).join(" · ");
  const max = item.model === IMAGE_MODEL ? 2000 : CHAT_LIMITS.maxTextLength;
  const problem = text.length > max ? `文字最多 ${max} 字` : !text.trim() && !linked ? "请输入消息" : "";
  return (
    <div className="queue-editor">
      <Textarea aria-label={`排队消息 ${index + 1} 的文字`} rows={2} value={text} autoFocus
        onChange={event => change(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") { event.stopPropagation(); event.preventDefault(); cancel(); }
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            if (!problem) save();
          }
        }} />
      <div>
        {problem ? <span role="alert">{problem}</span> : <span>{linked}</span>}
        {steer}
        <ChatButton label="取消编辑" shortcut="Esc" onClick={cancel}><X size={14} /></ChatButton>
        <ChatButton label="保存编辑" shortcut="Enter" disabled={!!problem} onClick={save}><Check size={15} /></ChatButton>
      </div>
    </div>
  );
}

export function MessageQueue({ queue, active = false, hideToggle, onEditingChange }: {
  queue: QueueControls;
  active?: boolean;
  hideToggle?: boolean;
  onEditingChange?: (editing: boolean) => void;
}) {
  const [edit, setEdit] = useState<Edit | null>(null);
  const { items, paused, awaitingDecision, submitting } = queue;
  const editing = !!edit && edit.id !== submitting && items.some(item => item.id === edit.id);
  useLayoutEffect(() => { onEditingChange?.(editing); }, [editing, onEditingChange]);
  if (!items.length && !active) return null;
  const status = paused ? "已暂停" : awaitingDecision ? "等待处理提案" : "";
  const toggle = paused ? "恢复队列" : "暂停队列";

  return (
    <section className="clover-queue" aria-label="发送队列">
      <header>
        <ListOrdered size={15} aria-hidden="true" />
        <span role="status">等待队列 · {items.length}{status && ` · ${status}`}</span>
        {!hideToggle && <ChatButton label={toggle} hint={editing ? "请先保存或取消编辑" : toggle}
          disabled={editing} className={paused ? "queue-resume" : "clover-icon-button"} onClick={() => queue.setPaused(!paused)}>
          {paused ? <><Play size={13} />恢复</> : <Pause size={14} />}
        </ChatButton>}
      </header>
      {!!items.length && <ol>
        {items.map((item, index) => {
          const locked = submitting === item.id;
          const summary = queuedSummary(item);
          const steer = <QueueSteer queue={queue} id={item.id} index={index} editing={editing} />;
          if (!locked && edit?.id === item.id) return <li key={item.id}>
            <QueueEditor item={item} index={index} steer={steer} text={edit.text} change={text => setEdit({ id: item.id, text })}
              cancel={() => setEdit(null)} save={() => {
                if (queue.edit(item.id, edit.text)) setEdit(null);
                else notify.fail("未能保存这条排队消息，请检查内容或队列状态");
              }} />
          </li>;
          return (
            <li key={item.id}>
              <span className="queue-summary" title={summary}>{summary}</span>
              {locked ? <>{steer}<Loader2 size={14} className="animate-spin" aria-label="正在发送" /></> : (
                <div className="queue-tools">
                  {steer}
                  <ChatButton label={`编辑排队消息 ${index + 1}`} hint="编辑文字" disabled={editing}
                    onClick={() => {
                      // 编辑期间不自动出队。保存和取消后仍暂停，由用户明确恢复。
                      queue.setPaused(true);
                      setEdit({ id: item.id, text: item.payload.text });
                    }}><Pencil size={13} /></ChatButton>
                  <ChatButton label={`上移排队消息 ${index + 1}`} hint="上移"
                    disabled={editing || index === 0 || items[index - 1].id === submitting}
                    onClick={() => queue.move(item.id, -1)}><ArrowUp size={14} /></ChatButton>
                  <ChatButton label={`下移排队消息 ${index + 1}`} hint="下移"
                    disabled={editing || index + 1 === items.length || items[index + 1].id === submitting}
                    onClick={() => queue.move(item.id, 1)}><ArrowDown size={14} /></ChatButton>
                  <ChatButton label={`移除排队消息 ${index + 1}`} hint="移出队列" disabled={editing}
                    onClick={() => queue.remove(item.id)}><X size={14} /></ChatButton>
                </div>
              )}
            </li>
          );
        })}
      </ol>}
    </section>
  );
}
