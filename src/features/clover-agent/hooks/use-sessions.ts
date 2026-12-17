import { useCallback, useRef, useState } from "react";
import type { PageRequest, PageResult } from "@/lib/paging";
import { notify } from "@/lib/notify";
import { saveSession, sessionPage, type ChatSession } from "../api/session";

export interface SessionControls {
  current: ChatSession | null;
  open: (id: string) => void;
  create: () => Promise<void>;
  rename: (id: string, title: string) => Promise<void>;
  loading: boolean;
  version: number;
  source: (request: PageRequest, query?: string) => Promise<PageResult<ChatSession>>;
}

function remembered(key: string) {
  try { return sessionStorage.getItem(key) || undefined; } catch { return undefined; }
}

// 默认对话的草稿和队列用 scope 作键。映射与草稿同生命周期，不能因工作台卸载而丢失。
const defaults = new Map<string, string>();

export function useSessions(projectId: string, scope: string) {
  const key = "clover:" + scope;
  const [selected, setSelected] = useState<string | undefined>(() => remembered(key));
  const [current, setCurrent] = useState<ChatSession | null>(null);
  const [loading, setLoading] = useState(false);
  const saving = useRef(false);
  const [version, setVersion] = useState(0);
  const source = useCallback<SessionControls["source"]>((request, query) => sessionPage(projectId, request, query), [projectId]);
  const onSession = useCallback((session: ChatSession) => {
    if (!selected) defaults.set(scope, session.id);
    setCurrent(session);
  }, [selected, scope]);

  function select(id: string, item: ChatSession | null) {
    if (current?.id === id) return;
    const target = defaults.get(scope) === id ? undefined : id;
    try {
      if (target) sessionStorage.setItem(key, target);
      else sessionStorage.removeItem(key);
    } catch { /* Storage may be blocked in an embedded preview. */ }
    setSelected(target);
    setCurrent(item);
  }

  async function save(title: string, id?: string) {
    if (saving.current) return;
    saving.current = true;
    setLoading(true);
    try {
      const session = await saveSession(projectId, title.trim(), id);
      if (!id) select(session.id, session);
      else if (current?.id === id) setCurrent(session);
      setVersion(n => n + 1);
    } catch (error) {
      notify.fail(id ? "重命名失败，请重试" : "新建对话失败，请重试");
      throw error;
    } finally {
      saving.current = false;
      setLoading(false);
    }
  }

  const sessions: SessionControls = {
    current, loading, source, version,
    open: id => { if (!saving.current) select(id, null); },
    create: () => save("新对话"),
    rename: (id, title) => save(title, id),
  };
  return { sessions, selected, onSession };
}
