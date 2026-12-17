import { lazy, Suspense, useState } from "react";
import { Bot, ChevronDown, FileUp, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EditorTooltip } from "@/components/ui/editor-tooltip";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { usePagedList } from "@/hooks/use-paged-list";
import { notify } from "@/lib/notify";
import { CmsPageHeader } from "@/components/cms/cms-page-header";
import { AssistantAvatarView } from "./assistant-avatar-view";
import { AssistantDialog } from "./assistant-dialog";
import { ListLoadMore } from "@/components/list-load-more/list-load-more";
import { LoadError } from "@/components/cms/load-error";
import { modelName } from "../model/models";
import { ASSISTANT_PRESETS } from "../model/assistant-presets";
import { assistantPage, createAssistant, removeAssistant, updateAssistant, type Assistant } from "../api/assistants";
import "./assistant-import.css";

const ImportDialog = lazy(() => import("./assistant-import-dialog").then(m => ({ default: m.AssistantImportDialog })));
type Editor = { initial?: Assistant; seed?: { name: string; prompt: string; avatar?: string }; imported?: boolean };

/** 管理端「小助手」：卡片列表（列表接口统一分页，一页 20 个）+ 新建 / 编辑 / 删除。 */
export function AssistantManager() {
  const confirm = useConfirm();
  const [editing, setEditing] = useState<Editor | null>(null);
  const [importing, setImporting] = useState(false);
  const list = usePagedList({ remote: assistantPage, key: "all" });
  const remove = async (a: Assistant) => {
    if (!await confirm({ title: `删除小助手「${a.name}」？`, description: "删除后无法恢复；正在使用它的 AI 输入框需要重新选择。", confirmText: "删除", tone: "destructive" })) return;
    try {
      await removeAssistant(a.id);
      notify.success("已删除小助手");
      void list.refresh();
    } catch (cause) {
      notify.error("删除失败", cause);
    }
  };
  return <div className="assistant-manager">
    <CmsPageHeader title="小助手" description="把常用的设计偏好写成 Prompt，生成户型和布局时一键调用。" actions={<>
      <EditorTooltip label="刷新" disabled={list.loading}>
        <Button variant="outline" className="cms-icon-button" aria-label="刷新" disabled={list.loading} aria-busy={list.loading} onClick={list.reload}><RefreshCw className={list.loading ? "animate-spin" : ""} /></Button>
      </EditorTooltip>
      <Button variant="outline" onClick={() => setImporting(true)}><FileUp />导入 SKILL.md</Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button><Plus />新建小助手<ChevronDown /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="toolbar-menu">
          <DropdownMenuItem onSelect={() => setEditing({})}><Plus />空白小助手</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="project-menu-heading">从预设创建</DropdownMenuLabel>
          {ASSISTANT_PRESETS.map(seed => (
            <DropdownMenuItem key={seed.name} onSelect={() => setEditing({ seed })}>
              <AssistantAvatarView avatar={seed.avatar} size={18} />{seed.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>} />
    {list.error && !list.list.length ? <LoadError title="小助手读取失败" message={list.error} retrying={list.loading} onRetry={list.reload} />
      : list.loading && !list.list.length ? <ul className="assistant-grid" aria-busy="true">{[0, 1, 2].map((i) => <li key={i} className="assistant-card is-skeleton" />)}</ul>
      : !list.list.length ? <div className="cms-empty"><Bot size={36} /><p>还没有小助手，新建一个，把你的设计习惯交给 AI。</p><Button onClick={() => setEditing({})}><Plus />新建小助手</Button></div>
      : <>
        {list.error && <LoadError title="小助手读取失败" message={list.error} retrying={list.loadingMore} onRetry={() => void list.refresh()} />}
        <ul className="assistant-grid">
          {list.list.map((a) => <li key={a.id} className="assistant-card">
            <div className="assistant-card-head">
              <AssistantAvatarView avatar={a.avatar} size={44} />
              <div className="assistant-card-title"><b>{a.name}</b><small>{modelName(a.model)}</small></div>
              <div className="assistant-card-actions">
                <EditorTooltip label="编辑"><button type="button" aria-label={`编辑${a.name}`} onClick={() => setEditing({ initial: a })}><Pencil size={15} /></button></EditorTooltip>
                <EditorTooltip label="删除"><button type="button" className="is-danger" aria-label={`删除${a.name}`} onClick={() => void remove(a)}><Trash2 size={15} /></button></EditorTooltip>
              </div>
            </div>
            <p className="assistant-card-prompt">{a.prompt.trim() || "未填写 Prompt"}</p>
          </li>)}
        </ul>
        <ListLoadMore list={list} />
      </>}
    {importing && <Suspense fallback={null}>
      <ImportDialog onClose={() => setImporting(false)} onImport={seed => {
        setImporting(false);
        setEditing({ seed, imported: true });
      }} />
    </Suspense>}
    <AssistantDialog
      open={editing !== null}
      initial={editing?.initial}
      seed={editing?.seed}
      imported={editing?.imported}
      onClose={() => setEditing(null)}
      onSave={async (input) => {
        if (editing?.initial) { await updateAssistant(editing.initial.id, input); notify.success("已保存小助手"); }
        else { await createAssistant(input); notify.success("已创建小助手"); }
        void list.refresh();
      }}
    />
  </div>;
}
