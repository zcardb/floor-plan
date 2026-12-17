import { useState } from "react";
import { Check, CirclePlus, Loader2, Pencil, Search, X } from "lucide-react";
import { ListLoadMore } from "@/components/list-load-more/list-load-more";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { usePagedList } from "@/hooks/use-paged-list";
import { MENU_PAGE_SIZE } from "@/lib/paging";
import type { SessionControls } from "../hooks/use-sessions";
import { ChatButton } from "./chat-controls";

type Session = NonNullable<SessionControls["current"]>;

/** 弹层打开才加载当前项目的会话，列表版本变化时重新读取。 */
export function SessionList({ sessions, reason }: ActionProps) {
  const [query, setQuery] = useState("");
  const search = useDebouncedValue(query.trim());
  const listKey = `${sessions.version}:${search}`;
  const pages = usePagedList<Session>({
    remote: sessions.current ? request => sessions.source(request, search) : null,
    key: listKey,
    pageSize: MENU_PAGE_SIZE,
  });
  // 搜索防抖与首屏重读期间不展示旧结果，避免选错会话或触发上一轮分页。
  const loading = pages.loading || query.trim() !== search;
  const [edit, setEdit] = useState<Session | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!edit?.title.trim() || saving) return;
    setSaving(true);
    try {
      await sessions.rename(edit.id, edit.title.trim());
      setEdit(null);
    } catch {
      // 请求层已提示错误，保留输入以便重试。
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="clover-sessions">
      <h3>会话历史</h3>
      <label className="clover-session-search">
        <Search size={15} />
        <input type="search" maxLength={60} disabled={!sessions.current || saving} value={query}
          placeholder="搜索历史对话" aria-label="搜索历史对话"
          onChange={e => { setQuery(e.target.value); setEdit(null); }} />
      </label>
      {reason && !saving && <p role="status">{reason}</p>}
      <div className="clover-session-scroll" key={listKey}>
        <ul aria-label="对话列表" aria-busy={loading || pages.loadingMore}>
          {!loading && pages.list.map(item => (
            <li key={item.id}>
              {edit?.id === item.id ? (
                <>
                  <input aria-label="对话名称" value={edit.title} autoFocus maxLength={60} disabled={saving}
                    onFocus={e => e.target.select()} onChange={e => setEdit({ ...edit, title: e.target.value })}
                    onKeyDown={e => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                        e.preventDefault();
                        void save();
                      }
                    }} />
                  <ChatButton label="取消重命名" disabled={saving} onClick={() => setEdit(null)}><X size={14} /></ChatButton>
                  <ChatButton label="保存名称" disabled={saving || !edit.title.trim()} onClick={save}>
                    {saving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                  </ChatButton>
                </>
              ) : (
                <>
                  <button type="button" aria-current={sessions.current?.id === item.id || undefined} title={item.title}
                    disabled={saving || !!reason} onClick={() => {
                      if (sessions.current?.id !== item.id) sessions.open(item.id);
                    }}>
                    <span>{item.title}</span>
                    {sessions.current?.id === item.id && <Check size={14} aria-label="当前对话" />}
                  </button>
                  <ChatButton label={`重命名对话：${item.title}`} hint={reason || "重命名"} disabled={saving || !!reason} onClick={() => setEdit(item)}>
                    <Pencil size={14} />
                  </ChatButton>
                </>
              )}
            </li>
          ))}
        </ul>
        {loading ? (
          <p role="status"><Loader2 size={15} className="animate-spin" />加载对话中…</p>
        ) : pages.error ? (
          <p role="alert">读取对话失败<button type="button" className="clover-link-button" onClick={pages.reload}>重试</button></p>
        ) : !reason && !pages.list.length ? (
          <p>{search ? "没有匹配的对话" : "暂无对话"}</p>
        ) : <ListLoadMore list={pages} />}
      </div>
    </div>
  );
}

type ActionProps = { sessions: SessionControls; reason: string };

export function NewSession({ sessions, reason }: ActionProps) {
  const [creating, setCreating] = useState(false);
  const create = async () => {
    if (creating || reason) return;
    setCreating(true);
    try {
      await sessions.create();
    } catch {
      // 请求层已提示错误，当前对话保持不变。
    } finally {
      setCreating(false);
    }
  };
  return (
    <ChatButton label="新建对话" hint={reason || "新建对话"} disabled={creating || !!reason} onClick={create}>
      {creating ? <Loader2 size={17} className="animate-spin" /> : <CirclePlus size={18} />}
    </ChatButton>
  );
}
