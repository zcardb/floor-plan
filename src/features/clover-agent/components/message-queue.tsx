import { ListOrdered, Loader2, Pause, Play, X } from "lucide-react";
import { queuedSummary, type QueueControls } from "../model/message-queue";
import { ChatButton } from "./chat-controls";
import "./message-queue.css";

export function MessageQueue({ queue }: { queue: QueueControls }) {
  const { items, paused, awaitingDecision, submitting } = queue;
  if (!items.length) return null;
  const status = paused ? "已暂停" : awaitingDecision ? "等待处理提案" : "排队中";
  return (
    <section className="clover-queue" aria-label="发送队列">
      <header>
        <ListOrdered size={15} aria-hidden="true" />
        <span role="status">{status} · {items.length}</span>
        <ChatButton label={paused ? "恢复队列" : "暂停队列"} onClick={() => queue.setPaused(!paused)}>
          {paused ? <Play size={14} /> : <Pause size={14} />}
        </ChatButton>
      </header>
      <ol>
        {items.map((item, index) => {
          const text = queuedSummary(item);
          return (
            <li key={item.id}>
              <span title={text}>{text}</span>
              {submitting === item.id
                ? <Loader2 size={14} className="animate-spin" aria-label="正在发送" />
                : <ChatButton label={`移除排队消息 ${index + 1}`} hint="移出队列" onClick={() => queue.remove(item.id)}>
                    <X size={14} />
                  </ChatButton>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
