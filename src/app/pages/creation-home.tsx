import { Suspense, useEffect, useRef, useState } from "react";
import { ArrowRight, FolderOpen, Loader2, MessageSquarePlus, RotateCcw } from "lucide-react";
import { AiIcon } from "@/components/ai-icon/ai-icon";
import { LoadError } from "@/components/cms/load-error";
import { ListLoadMore } from "@/components/list-load-more/list-load-more";
import { Logo } from "@/components/logo/logo";
import { PlanThumbnail, PresetThumbnail } from "@/components/plan-thumbnail/plan-thumbnail";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { AssistantMenu, ChatModelMenu, readChatModel, rememberChatModel } from "@/features/clover-agent";
import { projectPage, type ProjectSummary } from "@/features/projects";
import { useAsyncAction } from "@/hooks/use-async-action";
import { usePagedList } from "@/hooks/use-paged-list";
import { TEMPLATE_PRESETS } from "@/lib/floor-plan/templates";
import type { Design } from "@/lib/floor-plan/types";
import { errorMessage, notify } from "@/lib/notify";
import { MENU_PAGE_SIZE } from "@/lib/paging";
import { CreationComposer } from "./creation-composer";
import { creationFileError, extension, isPlan } from "./creation-files";
import { CreationPreview } from "./creation-preview";
import "./creation-home.css";

export type HomeTurn = { role: "user" | "assistant"; text: string };
export type HomeDraft = { name: string; design: Design; summary: string; notes?: string[] };
export type HomeRequest = {
  text: string;
  files: File[];
  model: string;
  assistant?: { name: string; prompt: string };
  knowledgeEnabled: boolean;
  signal: AbortSignal;
};

export type HomeImportOptions = Pick<HomeRequest, "assistant" | "knowledgeEnabled" | "model"> & {
  followup?: string;
  unsent?: string;
};

interface Props {
  owner?: string;
  login: () => void;
  guest: () => void;
  manage: () => void;
  openProject: (row: ProjectSummary) => Promise<boolean>;
  start: (request: HomeRequest) => Promise<boolean>;
  create: (draft: HomeDraft, history: HomeTurn[], options: HomeImportOptions) => Promise<boolean>;
}

function RecentProjects({ owner, openProject, disabled }: Pick<Props, "owner" | "openProject"> & { disabled: boolean }) {
  const pages = usePagedList({ remote: projectPage, key: owner!, pageSize: MENU_PAGE_SIZE });
  const opening = useAsyncAction(openProject, row => row.id);
  if (pages.loading) return <div className="creation-recent" role="status"><Loader2 size={15} className="animate-spin" />正在读取最近项目…</div>;
  if (!pages.list.length && !pages.error) return null;
  return <section className="creation-recent" aria-label="最近项目">
    <h2>最近项目</h2>
    <div className="creation-recent-scroll">
      <ul>{pages.list.map(project =>
        <li key={project.id}>
          <button type="button" aria-label={`打开项目 ${project.name}`} disabled={disabled || opening.pending}
            onClick={() => void opening.run(project).catch(cause => notify.error("项目打开失败", cause))}>
            <span className="creation-thumb">{project.thumbnail
              ? <PlanThumbnail design={project.thumbnail} label={project.name + " 平面图"} />
              : <FolderOpen size={17} />}</span>
            <strong>{project.name}</strong>
            {opening.pendingKey === project.id ? <Loader2 className="animate-spin" size={14} /> : <ArrowRight size={14} />}
          </button>
        </li>)}</ul>
      {pages.error ? <LoadError title="最近项目读取失败" message={pages.error} onRetry={pages.reload} /> : <ListLoadMore list={pages} />}
    </div>
  </section>;
}

/** 登录前的输入允许带入首次登录；已有账号退出或切换时必须连同文件和在途请求一起清空。 */
export default function CreationHome(props: Props) {
  const [scope, setScope] = useState({ owner: props.owner, generation: 0 });
  if (scope.owner !== props.owner) {
    setScope({ owner: props.owner, generation: scope.generation + (scope.owner ? 1 : 0) });
  }
  return <CreationSession key={scope.generation} {...props} />;
}

function CreationSession({ owner, login, guest, manage, openProject, start, create }: Props) {
  const confirm = useConfirm();
  const [model, setModel] = useState(readChatModel);
  const [assistant, setAssistant] = useState<HomeRequest["assistant"]>();
  const [knowledgeEnabled, setKnowledgeEnabled] = useState(true);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [preview, setPreview] = useState<{ draft: HomeDraft; history: HomeTurn[] } | null>(null);
  const [opening, setOpening] = useState(false);
  const [failure, setFailure] = useState<{ message: string; intent: "create" | "send" } | null>(null);
  const active = useRef<AbortController | null>(null);
  const local = files.length === 1 && isPlan(files[0]);
  const action = local ? "解析图纸" : preview ? owner ? "发送调整要求" : "登录后发送"
    : owner ? "生成户型" : "登录后生成";

  useEffect(() => () => active.current?.abort(), []);

  // 首页只解析确定性的本地文件。AI 任务由项目工作台接管，不在这里等待模型。
  const submit = useAsyncAction(async (intent: "create" | "send") => {
    if (opening || active.current) return;
    if (intent === "send" && !text.trim() && !files.length) return;
    if (!local && !owner) return login();
    if (preview && !preview.draft.name.trim()) {
      setFailure({ intent, message: "请填写项目名称" });
      return;
    }
    const run = new AbortController();
    active.current = run;
    setFailure(null);
    try {
      if (local) {
        const { importDraft } = await import("@/features/dxf-import");
        run.signal.throwIfAborted();
        const draft = await importDraft(files[0]);
        if (run.signal.aborted) return;
        setPreview({ draft, history: [
          { role: "user", text: `从 ${extension(files[0]).toUpperCase()} 还原户型` },
          { role: "assistant", text: `本地解析 · ${draft.summary}` },
        ] });
        setFiles([]);
        if (text.trim()) notify.info("图纸已还原，文字需求尚未发送");
        return;
      }
      const options = { model, assistant, knowledgeEnabled: !!owner && knowledgeEnabled };
      const opened = preview
        ? await create({ ...preview.draft, name: preview.draft.name.trim() }, preview.history, {
          ...options,
          ...(intent === "send" ? { followup: text.trim() } : text.trim() ? { unsent: text } : {}),
        })
        : await start({ ...options, text: text.trim(), files, signal: run.signal });
      if (run.signal.aborted) return;
      if (opened) setOpening(true);
      else setFailure({ intent, message: "未能创建项目，输入已保留" });
    } catch (cause) {
      if (!run.signal.aborted) setFailure({ intent, message: errorMessage(cause, "未能打开项目，请重试") });
    } finally {
      if (active.current === run) active.current = null;
    }
  });
  const busy = submit.pending || opening;
  const startOver = async () => {
    if (!await confirm({
      title: "开始新对话？", description: "当前未创建为项目的户型草稿和对话将被清除。",
      cancelText: "继续编辑", confirmText: "新对话",
    })) return;
    setPreview(null);
    setText("");
    setFiles([]);
    setFailure(null);
  };

  const composer = (
    <CreationComposer text={text} setText={value => { setText(value); setFailure(null); }} files={files}
      tools={local ? <span className="creation-local">本地解析</span> : <>
        <Suspense fallback={<span className="creation-assistant-placeholder" />}>
          <AssistantMenu value={assistant} enabled={knowledgeEnabled} loggedIn={!!owner}
            onChange={setAssistant} onEnabledChange={setKnowledgeEnabled} disabled={busy} />
        </Suspense>
        <ChatModelMenu plan value={model} disabled={busy} onChange={id => {
          setModel(id);
          rememberChatModel(id);
        }} />
      </>}
      add={picked => {
        const next = [...files, ...picked];
        const problem = creationFileError(next);
        if (problem) return notify.fail(problem);
        setFiles(next);
        setFailure(null);
      }}
      remove={i => { setFiles(files.filter((_, j) => j !== i)); setFailure(null); }}
      busy={busy} hasDraft={!!preview} action={action} send={() => void submit.run("send")} />
  );
  const error = failure && (
    <div className="creation-status creation-problem" role="alert">
      <span>{failure.message}</span>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void submit.run(failure.intent)}><RotateCcw />重试</Button>
    </div>
  );
  return (
    <main className="creation-home">
      <header className="creation-header">
        <div><Logo size={28} />筑间</div>
        {preview && <Button variant="ghost" onClick={() => void startOver()} disabled={busy}><MessageSquarePlus />新对话</Button>}
        {owner ? <Button variant="outline" onClick={manage} disabled={busy}><FolderOpen />项目管理</Button> :
          <Button variant="outline" onClick={login} disabled={busy}>登录</Button>}
      </header>
      {!preview ? (
        <div className="creation-start">
          <div className="creation-welcome">
            <div className="cms-heading"><h1><AiIcon size={24} />你好，我是小筑</h1></div>
            {composer}
            {error}
          </div>
          {owner ? <RecentProjects owner={owner} openProject={openProject} disabled={busy} /> :
            <button type="button" className="creation-guest" onClick={guest} disabled={busy}>
              <PresetThumbnail preset={TEMPLATE_PRESETS[0]} />
              <span><strong>游客体验</strong><small>{TEMPLATE_PRESETS[0].name}</small></span>
              <ArrowRight size={16} />
            </button>}
        </div>
      ) : (
        <div className="creation-workspace">
          <section className="creation-chat" aria-label="图纸调整">
            <div role="log" className="creation-history">
              {preview.history.map(turn => <article key={turn.role} data-role={turn.role} aria-label={turn.role === "user" ? "我" : "本地解析"}>
                <p>{turn.text}</p>
              </article>)}
              {error}
            </div>
            {composer}
          </section>
          <CreationPreview draft={preview.draft} saving={busy} loggedIn={!!owner}
            rename={name => {
              setFailure(null);
              setPreview({ ...preview, draft: { ...preview.draft, name } });
            }}
            create={() => void submit.run("create")} />
        </div>
      )}
    </main>
  );
}
