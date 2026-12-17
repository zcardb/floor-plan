import { useRef, useState } from "react";
import { Armchair, ArrowUpRight, BookOpen, FileText, FileUp, Palette, Pencil, Plus, RefreshCw, ScanSearch, Trash2 } from "lucide-react";
import { CmsFilterGroup } from "@/components/cms/cms-filter-group";
import { CmsPageHeader } from "@/components/cms/cms-page-header";
import { CmsSearchField } from "@/components/cms/cms-search-field";
import { LoadError } from "@/components/cms/load-error";
import { ListLoadMore } from "@/components/list-load-more/list-load-more";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { EditorTooltip } from "@/components/ui/editor-tooltip";
import { Switch } from "@/components/ui/switch";
import { useAsyncAction } from "@/hooks/use-async-action";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { usePagedList } from "@/hooks/use-paged-list";
import type { AccountCostSettings } from "@/lib/floor-plan/cost-defaults";
import { notify } from "@/lib/notify";
import { deleteKnowledge, knowledgePage, saveKnowledge } from "../api/knowledge";
import type { KnowledgeEntry, KnowledgeInput, KnowledgeKind } from "../types";
import { KnowledgeEditor, type EditorDraft } from "./knowledge-editor";
import { kinds, limits, readKnowledgeFile } from "./knowledge-fields";
import { KnowledgeSearch } from "./knowledge-search";
import "./knowledge.css";

type Filter = KnowledgeKind | "all";
const categories = { all: "全部", ...kinds };
const date = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });

interface Props {
  onSource: (id: "furniture" | "styles") => void;
  onDirty: (dirty: boolean) => void;
  defaults: AccountCostSettings;
  costsLoading?: boolean;
  costsError?: string;
}

function KnowledgeRow({ entry, disabled, onEdit, onToggle, onDelete }: {
  entry: KnowledgeEntry;
  disabled: boolean;
  onEdit: (preview: boolean) => void;
  onToggle: () => void;
  onDelete: () => void;
}) {
  return (
    <li className="knowledge-row" data-kind={entry.kind}>
      <button type="button" className="knowledge-open" disabled={disabled} onClick={() => onEdit(true)} aria-label={`查看知识：${entry.title}`}>
        <FileText size={18} />
        <span className="knowledge-summary">
          <strong>{entry.title}</strong>
          <span>{entry.body}</span>
          {!!entry.tags.length && <span className="knowledge-tags">{entry.tags.map(tag => <span key={tag}>{tag}</span>)}</span>}
        </span>
      </button>
      <span className="knowledge-kind">{kinds[entry.kind]}</span>
      <time dateTime={entry.updatedAt}>{date.format(new Date(entry.updatedAt))}</time>
      <div className="knowledge-actions">
        <label className="knowledge-toggle">
          <Switch checked={entry.enabled} disabled={disabled} aria-label={`启用知识：${entry.title}`} onCheckedChange={onToggle} />
          <span>{entry.enabled ? "已启用" : "已停用"}</span>
        </label>
        <EditorTooltip label="编辑">
          <button type="button" aria-label={`编辑知识：${entry.title}`} disabled={disabled} onClick={() => onEdit(false)}><Pencil size={15} /></button>
        </EditorTooltip>
        <EditorTooltip label="删除">
          <button type="button" className="is-danger" aria-label={`删除知识：${entry.title}`} disabled={disabled} onClick={onDelete}><Trash2 size={15} /></button>
        </EditorTooltip>
      </div>
    </li>
  );
}

export function KnowledgeManager({ onSource, onDirty, defaults, costsLoading, costsError }: Props) {
  const confirm = useConfirm();
  const [category, setCategory] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<EditorDraft | null>(null);
  const [searching, setSearching] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const search = useDebouncedValue(query.trim());
  const pages = usePagedList<KnowledgeEntry>({
    remote: request => knowledgePage(request, { query: search, kind: category }),
    key: JSON.stringify([category, search]),
  });
  const loading = pages.loading || query.trim() !== search;
  const full = pages.counts.all >= limits.entries;
  const filtered = !!search || category !== "all";
  const blank: KnowledgeInput = { kind: category === "all" ? "standard" : category, title: "", tags: [], body: "", enabled: true };
  const start = () => setDraft({ initial: blank });
  const save = async (input: KnowledgeInput) => {
    await saveKnowledge(input);
    notify.success(input.id ? "已保存知识" : "已添加知识");
    if (!input.id && (query || category !== "all")) {
      setQuery("");
      setCategory("all");
    } else {
      await pages.refresh();
    }
  };
  const modify = useAsyncAction(async (entry: KnowledgeEntry, remove: boolean) => {
    if (remove && !await confirm({
      title: "删除这条知识？",
      description: `「${entry.title}」将从个人知识库中移除，删除后不可恢复。`,
      confirmText: "删除", tone: "destructive",
    })) return;
    try {
      if (remove) await deleteKnowledge(entry);
      else await saveKnowledge({ ...entry, enabled: !entry.enabled });
      notify.success(remove ? "已删除知识" : entry.enabled ? "已停用知识" : "已启用知识");
      await pages.refresh();
    } catch (cause) {
      notify.error(remove ? "删除失败" : "状态更新失败", cause);
    }
  });
  const readFile = useAsyncAction(async (selected: File) => {
    try {
      const fields = await readKnowledgeFile(selected);
      setDraft({ initial: { ...blank, ...fields }, imported: true });
    } catch (cause) {
      notify.error("导入失败", cause);
    }
  });
  const disabled = modify.pending || readFile.pending;

  return (
    <div className="knowledge-manager">
      <CmsPageHeader title="知识库"
        description={pages.counts.all === undefined ? "个人知识与关联资料" : `个人知识 ${pages.counts.all} / ${limits.entries} 条 · 已启用 ${pages.counts.enabled ?? 0} 条`}
        search={<CmsSearchField label="搜索知识" placeholder="搜索标题、正文、标签…" value={query} onChange={setQuery}
          loading={loading} matchCount={loading || pages.error ? undefined : pages.pagination.total} />}
        actions={<>
          <EditorTooltip label="刷新" disabled={loading || pages.loadingMore}>
            <Button variant="outline" className="cms-icon-button" aria-label="刷新" disabled={loading || pages.loadingMore} onClick={pages.reload}>
              <RefreshCw className={loading || pages.loadingMore ? "animate-spin" : undefined} />
            </Button>
          </EditorTooltip>
          <input ref={file} type="file" hidden accept=".md,.txt" onChange={event => {
            const picked = event.target.files?.[0];
            event.target.value = "";
            if (picked) void readFile.run(picked);
          }} />
          <Button variant="outline" loading={readFile.pending} disabled={full || disabled} onClick={() => file.current?.click()}>
            {!readFile.pending && <FileUp />}导入文件
          </Button>
          <Button disabled={full || disabled} onClick={start}><Plus />新建知识</Button>
        </>}
      />
      <div className="knowledge-sources">
        <span>实时关联</span>
        <button type="button" onClick={() => onSource("furniture")}><Armchair size={15} />家具与价格<ArrowUpRight size={13} /></button>
        <button type="button" onClick={() => onSource("styles")}><Palette size={15} />装修风格<ArrowUpRight size={13} /></button>
        <Button variant="outline" disabled={costsLoading} onClick={() => setSearching(true)}><ScanSearch />检索测试</Button>
      </div>
      {full && <p className="knowledge-problem" role="status">已达到 {limits.entries} 条知识上限</p>}
      <div className="cms-filter-rows">
        <CmsFilterGroup ariaLabel="知识分类" value={category} onChange={id => setCategory(id as Filter)}
          chips={Object.entries(categories).map(([id, label]) => ({ id, label, meta: String(pages.counts[id] ?? 0) }))} />
      </div>

      {loading ? (
        <div className="knowledge-loading" role="status" aria-label="加载知识" aria-busy>
          {[1, 2, 3, 4].map(n => <div key={n}><span className="cms-skeleton cms-skeleton-title" /><span className="cms-skeleton cms-skeleton-description" /></div>)}
        </div>
      ) : <>
        {pages.error && <LoadError title="知识读取失败" message={pages.error} onRetry={pages.reload} />}
        {!pages.error && !pages.list.length && (
          <div className="cms-empty">
            <BookOpen size={32} />
            <p>{filtered ? "没有匹配的知识" : "还没有个人知识"}</p>
            {filtered ?
              <Button variant="outline" onClick={() => { setQuery(""); setCategory("all"); }}>清除筛选</Button> :
              <Button variant="outline" disabled={disabled} onClick={start}><Plus />添加第一条知识</Button>}
          </div>
        )}
        {!!pages.list.length && <>
          <div className="knowledge-head" aria-hidden="true"><span>知识条目</span><span>分类</span><span>最近更新</span><span>状态与操作</span></div>
          <ul aria-label="知识条目">
            {pages.list.map(entry => (
              <KnowledgeRow entry={entry} key={entry.id} disabled={disabled}
                onEdit={preview => setDraft({ initial: entry, preview })}
                onToggle={() => void modify.run(entry, false)} onDelete={() => void modify.run(entry, true)} />
            ))}
          </ul>
          {!pages.error && <ListLoadMore list={pages} />}
        </>}
      </>}
      {draft && <KnowledgeEditor draft={draft} onClose={() => setDraft(null)} onSave={save} onDirty={onDirty} />}
      {searching && <KnowledgeSearch defaults={defaults} costsError={costsError} onClose={() => setSearching(false)} />}
    </div>
  );
}
