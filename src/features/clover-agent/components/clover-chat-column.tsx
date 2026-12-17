import { useEffect, useRef, useState } from "react";
import { ImagePlus, MessageSquarePlus, Send, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { CONNECTION_LABELS } from "../model/connection";
import { COMMENT_LIMITS, sendIntent } from "../model/comments";
import type { CloverAgent } from "../hooks/use-clover-agent";

/** 已登录但 Worker 尚未连接时的说明；游客不显示它（游客点发送直接去登录）。 */
function connectionNote(agent: Pick<CloverAgent, "connection" | "reason">): string {
  switch (agent.connection) {
    case "unavailable": return `${agent.reason || "对话服务尚未接入"}，暂时无法发送。评论会保留在输入框里。`;
    case "expired": return `${agent.reason || "登录已过期"}，请重新登录后再发送。评论会保留在输入框里。`;
    case "authorizing":
    case "connecting":
    case "reconnecting": return "正在连接对话服务…";
    default: return "";
  }
}

export interface CloverChatColumnProps {
  agent: CloverAgent;
  loggedIn: boolean;
  /** 点击发送但未登录时调用：触发登录弹窗。 */
  login: () => void;
  /** 关闭 / 收起左侧对话栏。 */
  onCollapse?: () => void;
  /** 在画布上定位并选中被评论的部件。 */
  onLocate?: (commentId: string) => void;
}

/**
 * 左侧对话栏（第一阶段）：
 * - 顶部：标题、连接状态、收起；
 * - 中部：对话内容。Worker 未接入时如实说明，不显示假的回复；
 * - 底部输入框：待发送的评论（编号、部件名、文字、图片缩略，可定位 / 删除）与发送按钮。
 *   游客点击发送 → 触发登录；已登录但未连接 → 发送禁用并说明原因。
 */
export function CloverChatColumn({ agent, loggedIn, login, onCollapse, onLocate }: CloverChatColumnProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const count = agent.pending.length;
  const intent = sendIntent({ loggedIn, connection: agent.connection, pending: count });
  const canSend = intent === "send";
  const note = loggedIn ? connectionNote(agent) : "";

  useEffect(() => {
    listRef.current?.scrollTo?.({ top: listRef.current.scrollHeight });
  }, [count]);

  return (
    <section className="clover-column" aria-label="设计对话">
      <header className="clover-head">
        <div className="clover-head-title">
          <strong>设计对话</strong>
          <span className={cn("clover-status", `is-${agent.connection}`)} aria-live="polite">
            <i aria-hidden="true" />
            {CONNECTION_LABELS[agent.connection]}
          </span>
        </div>
        {onCollapse && (
          <button type="button" className="clover-icon-button" aria-label="收起对话栏" onClick={onCollapse}>
            <X size={16} />
          </button>
        )}
      </header>

      <div className="clover-messages" ref={listRef}>
        <div className="clover-empty">
          <MessageSquarePlus size={22} aria-hidden="true" />
          <p className="clover-empty-title">用评论指出想改的地方</p>
          <p className="clover-empty-desc">
            在画布工具条点「评论」，选中家具、房间、墙体或门窗，写下想法并确认。评论会出现在下方输入框，由 Agent 理解并修改方案。
          </p>
          {loggedIn && note && <p className="clover-note" role="status">{note}</p>}
          {loggedIn && agent.connection !== "online" && agent.connection !== "authorizing" && agent.connection !== "connecting" && agent.connection !== "reconnecting" && (
            <button type="button" className="clover-link-button" onClick={agent.retry}>重新连接</button>
          )}
          {!loggedIn && <p className="clover-note">登录后即可把评论发给 Agent。</p>}
        </div>
      </div>

      <footer className="clover-composer">
        {count > 0 && (
          <ul className="clover-pending" aria-label="待发送的评论">
            {agent.pending.map((c) => (
              <li key={c.id} className={cn("clover-pending-item", !c.alive && "is-orphaned")}>
                <span className="clover-pin-number" aria-hidden="true">{c.number}</span>
                <div className="clover-pending-body">
                  <div className="clover-pending-meta">
                    <span className="clover-target-chip">{c.targetLabel}</span>
                    {!c.alive && <span className="clover-orphan-tag">对象已不存在</span>}
                    {onLocate && c.alive && (
                      <button type="button" className="clover-link-button" onClick={() => onLocate(c.id)}>定位</button>
                    )}
                  </div>
                  {c.text && <p className="clover-pending-text">{c.text}</p>}
                  {c.images.length > 0 && (
                    <div className="clover-thumbs">
                      {c.images.map((img) => (
                        <img key={img.id} src={img.url} alt={img.name} className="clover-thumb" />
                      ))}
                    </div>
                  )}
                </div>
                <button type="button" className="clover-icon-button" aria-label={`删除评论 ${c.number}`} onClick={() => agent.withdraw(c.id)}>
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="clover-input-row">
          <div className="clover-input" aria-live="polite">
            {count > 0 ? `${count} 条评论待发送` : "在画布上添加评论…"}
          </div>
          <button
            type="button"
            className="clover-send"
            aria-label="发送"
            disabled={intent === "disabled"}
            title={loggedIn ? (canSend ? "发送给 Agent" : note || (count === 0 ? "先添加评论" : "")) : "登录后发送"}
            onClick={() => {
              if (intent === "login") { login(); return; }
              if (intent === "send") agent.sendAll();
            }}
          >
            <Send size={16} />
          </button>
        </div>
        {loggedIn && note && <p className="clover-composer-note" role="status">{note}</p>}
      </footer>
    </section>
  );
}

/** 评论编辑器：选中的部件作为目标，输入文字、附加图片，确认后进入左侧输入框。 */
export function CommentComposer({ agent, onCancel }: { agent: CloverAgent; onCancel?: () => void }) {
  const draft = agent.draft;
  const inputRef = useRef<HTMLInputElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => { areaRef.current?.focus(); }, [draft?.id]);
  if (!draft) return null;
  const canConfirm = draft.text.trim().length > 0 || draft.images.length > 0;
  const add = (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    agent.addDraftImages(Array.from(files));
  };
  return (
    <div
      className={cn("comment-composer", dragging && "is-dragging")}
      role="dialog"
      aria-label="添加评论"
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => { e.preventDefault(); setDragging(false); add(e.dataTransfer.files); }}
      onPaste={(e) => {
        const files = Array.from(e.clipboardData?.files ?? []);
        if (files.length) { e.preventDefault(); add(files); }
      }}
    >
      <div className="comment-composer-head">
        <span className="clover-target-chip">{draft.targetLabel}</span>
        <span className="comment-composer-hint">评论会加入左侧输入框</span>
        <button type="button" className="clover-icon-button" aria-label="取消评论" onClick={() => { agent.cancelDraft(); onCancel?.(); }}>
          <X size={14} />
        </button>
      </div>
      <textarea
        ref={areaRef}
        className="comment-composer-text"
        value={draft.text}
        maxLength={COMMENT_LIMITS.maxTextLength}
        placeholder="写下想怎么改，例如「这里换成一米八的床」…"
        rows={2}
        onChange={(e) => agent.setDraftText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.stopPropagation(); agent.cancelDraft(); onCancel?.(); }
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canConfirm) { e.preventDefault(); agent.confirmDraft(); }
        }}
      />
      {draft.images.length > 0 && (
        <div className="clover-thumbs">
          {draft.images.map((img) => (
            <span key={img.id} className="clover-thumb-wrap">
              <img src={img.url} alt={img.name} className="clover-thumb" />
              <button type="button" className="clover-thumb-remove" aria-label={`移除图片 ${img.name}`} onClick={() => agent.removeDraftImage(img.id)}>
                <X size={10} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="comment-composer-foot">
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => { add(e.target.files); e.target.value = ""; }}
        />
        <button
          type="button"
          className="clover-link-button"
          disabled={draft.images.length >= COMMENT_LIMITS.maxImages}
          onClick={() => inputRef.current?.click()}
        >
          <ImagePlus size={14} /> 图片
        </button>
        <span className="comment-composer-tip">可粘贴或拖入图片</span>
        <button type="button" className="clover-ghost-button" onClick={() => { agent.cancelDraft(); onCancel?.(); }}>取消</button>
        <button type="button" className="clover-primary-button" disabled={!canConfirm} onClick={() => agent.confirmDraft()}>确认评论</button>
      </div>
    </div>
  );
}
