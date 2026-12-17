import { Suspense, useEffect, useRef, useState } from "react";
import { ArrowRight, FolderOpen, Loader2, MessageSquarePlus, RotateCcw } from "lucide-react";
import { AiIcon } from "@/components/ai-icon/ai-icon";
import { LoadError } from "@/components/cms/load-error";
import { ListLoadMore } from "@/components/list-load-more/list-load-more";
import { Logo } from "@/components/logo/logo";
import { PlanThumbnail, PresetThumbnail } from "@/components/plan-thumbnail/plan-thumbnail";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { AssistantMenu, ChatModelMenu, findChatModel, readChatModel, rememberChatModel } from "@/features/clover-agent";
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

export type HomeTurn = { role: "user" | "assistant"; text: string; modelName?: string };
export type HomeDraft = { name: string; design: Design; summary: string; notes?: string[]; model?: string };
export type HomeRequest = {
  text: string;
  files: File[];
  model: string;
  assistant?: { name: string; prompt: string };
  knowledgeEnabled: boolean;
  previous?: Design;
  history: HomeTurn[];
  signal: AbortSignal;
};

interface Props {
  owner?: string;
  login: () => void;
  guest: () => void;
  manage: () => void;
  openProject: (row: ProjectSummary) => Promise<boolean>;
  generate: (request: HomeRequest) => Promise<HomeDraft>;
  quick?: (text: string) => Promise<HomeDraft>;
  create: (draft: HomeDraft, history: HomeTurn[], options: Pick<HomeRequest, "assistant" | "knowledgeEnabled">) => Promise<boolean>;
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

/** 重生成保留本轮输入和前序上下文，模型、助手、知识库开关按本次选择重新读取。 */
type DraftRequest = Pick<HomeRequest, "text" | "files" | "previous" | "history">;
type Version = { draft: HomeDraft; history: HomeTurn[]; repeat?: DraftRequest };
type RunKind = "local" | "quick" | "initial" | "adjust" | "repeat";
const progress = { local: "正在解析图纸", quick: "正在本地起稿", initial: "正在生成户型", adjust: "正在调整户型", repeat: "正在重新生成" };

function GenerationProgress({ kind, fallback }: { kind: RunKind; fallback?: () => void }) {
  const [start] = useState(Date.now);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [start]);
  return <div className="creation-status" role="status">
    <Loader2 className="animate-spin" size={15} />
    <span>{progress[kind]}<span aria-hidden="true"> · {seconds} 秒</span>
      {seconds >= 30 && <small>等待时间较长，尚未收到结果。停止后保留输入。</small>}
    </span>
    {fallback && seconds >= 15 && <Button variant="outline" size="sm" onClick={fallback}>改用本地起稿</Button>}
  </div>;
}

/** 登录前的输入允许带入首次登录；已有账号退出或切换时必须连同文件和在途请求一起清空。 */
export default function CreationHome(props: Props) {
  const [scope, setScope] = useState({ owner: props.owner, generation: 0 });
  if (scope.owner !== props.owner) {
    setScope({ owner: props.owner, generation: scope.generation + (scope.owner ? 1 : 0) });
  }
  return <CreationSession key={scope.generation} {...props} />;
}

function CreationSession({ owner, login, guest, manage, openProject, generate, create, quick }: Props) {
  const confirm = useConfirm();
  const [model, setModel] = useState(readChatModel);
  const [assistant, setAssistant] = useState<HomeRequest["assistant"]>();
  const [knowledgeEnabled, setKnowledgeEnabled] = useState(true);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [versions, setVersions] = useState<Version[]>([]);
  const [index, setIndex] = useState(0);
  const [running, setRunning] = useState<RunKind | null>(null);
  const [failure, setFailure] = useState<{ message: string; kind: RunKind } | null>(null);
  const controller = useRef<AbortController | null>(null);
  const messages = useRef<HTMLDivElement>(null);
  const current = versions[index];
  const busy = running !== null;
  const local = files.length === 1 && isPlan(files[0]);
  const action = !owner && !local ? "登录后生成" : local ? "解析图纸" : current ? "生成新版本" : "生成户型";

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    const list = messages.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [current, busy, failure]);

  const stop = () => {
    controller.current?.abort();
    controller.current = null;
    setRunning(null);
  };
  const save = useAsyncAction(async () => {
    if (!current || busy) return;
    if (!owner) return login();
    try {
      // 工作台的初始化协议只保存 role 和 text，不把助手提示词或原文件写进历史。
      const transcript = current.history.map(({ role, text, modelName }) => ({
        role, text: modelName ? `${text}\n模型：${modelName}` : text,
      }));
      if (!await create({ ...current.draft, name: current.draft.name.trim() }, transcript, { assistant, knowledgeEnabled })) {
        notify.fail("未能创建项目，草稿已保留");
      }
    } catch (cause) {
      notify.error("创建项目失败，草稿已保留", cause);
    }
  });

  const send = async (kind: RunKind = local ? "local" : current ? "adjust" : "initial") => {
    if (controller.current || save.pending) return;
    const request: DraftRequest | undefined = kind === "repeat" ? current?.repeat : {
      text: kind === "local" ? "" : text.trim(), files, history: current?.history ?? [], previous: current?.draft.design,
    };
    if (!request || (!request.text && !request.files.length)) return;
    if (!owner && kind !== "local") return login();
    const run = new AbortController();
    controller.current = run;
    setRunning(kind);
    setFailure(null);
    try {
      const draft = kind === "quick" && quick ? await quick(request.text) : await generate({
        ...request, signal: run.signal, model,
        assistant: kind === "local" ? undefined : assistant,
        knowledgeEnabled: !!owner && knowledgeEnabled && kind !== "local",
      });
      if (run.signal.aborted) return;
      const description = kind === "local" ? `从 ${extension(request.files[0]).toUpperCase()} 还原户型`
        : request.text || "根据参考资料生成户型";
      const summary = (kind === "quick" ? "本地起稿 · " : kind === "local" ? "本地解析 · " : "") + (draft.summary || draft.name);
      const modelName = kind === "quick" || kind === "local" ? undefined
        : findChatModel(draft.model || model)?.name ?? (draft.model || model);
      const history: HomeTurn[] = [...request.history, { role: "user", text: description }, { role: "assistant", text: summary, modelName }];
      setIndex(versions.length);
      setVersions([...versions, { draft, history, repeat: kind === "local" || kind === "quick" ? undefined : request }]);
      if (kind !== "repeat") {
        if (kind === "local" && text.trim()) notify.info("图纸已还原，文字需求保留在输入框中，尚未应用");
        else setText("");
        setFiles([]);
      }
    } catch (cause) {
      if (!run.signal.aborted) setFailure({ kind, message: errorMessage(cause, "未能生成户型，请重试") });
    } finally {
      if (controller.current === run) {
        controller.current = null;
        setRunning(null);
      }
    }
  };

  const startOver = async () => {
    if (!await confirm({
      title: "开始新对话？", description: "当前未创建为项目的户型草稿和对话将被清除。",
      cancelText: "继续编辑", confirmText: "新对话",
    })) return;
    stop();
    setVersions([]);
    setIndex(0);
    setText("");
    setFiles([]);
    setFailure(null);
  };
  const composer = (
    <CreationComposer text={text} setText={value => { setText(value); setFailure(null); }} files={files}
      tools={local || running === "quick" ? (
        <span className="creation-local">{local ? "本地解析" : "本地起稿"}</span>
      ) : <>
        <Suspense fallback={<span className="creation-assistant-placeholder" />}>
          <AssistantMenu value={assistant} enabled={knowledgeEnabled} loggedIn={!!owner}
            onChange={setAssistant} onEnabledChange={setKnowledgeEnabled} disabled={busy || save.pending} />
        </Suspense>
        <ChatModelMenu plan value={model} disabled={busy || save.pending} onChange={id => {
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
      busy={busy} disabled={save.pending} hasDraft={!!current} action={action} send={() => void send()} stop={stop} />
  );
  const fallback = quick && !current && !files.length && text.trim() && (running ?? failure?.kind) === "initial"
    ? () => { stop(); void send("quick"); } : undefined;
  const status = running ? <GenerationProgress key={running} kind={running} fallback={fallback} /> : failure ? (
    <div className="creation-status creation-problem" role="alert">
      <span>{failure.message}</span>
      {fallback && <Button variant="outline" size="sm" onClick={fallback}>改用本地起稿</Button>}
      <Button variant="outline" size="sm" onClick={() => void send(failure.kind)}><RotateCcw />重试</Button>
    </div>
  ) : null;
  return (
    <main className="creation-home" data-drafting={!!current || undefined}>
      <header className="creation-header">
        <div><Logo size={28} />筑间</div>
        {current && <Button variant="ghost" onClick={() => void startOver()} disabled={save.pending}><MessageSquarePlus />新对话</Button>}
        {owner ? <Button variant="outline" onClick={manage} disabled={busy || save.pending}><FolderOpen />项目管理</Button> :
          <Button variant="outline" onClick={login} disabled={busy || save.pending}>登录</Button>}
      </header>
      {!current ? (
        <div className="creation-start">
          <div className="creation-welcome">
            <div className="cms-heading"><h1><AiIcon size={24} />你好，我是小筑</h1></div>
            {composer}
            {status}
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
          <section className="creation-chat" aria-label="户型对话">
            <div ref={messages} role="log" className="creation-history">
              {current.history.map((turn, i) => <article key={i} data-role={turn.role} aria-label={turn.role === "user" ? "我" : turn.modelName ? "小筑" : "本地处理"}>
                {turn.modelName && <AiIcon size={15} />}
                <p>{turn.text}{turn.modelName && <small>模型：{turn.modelName}</small>}</p>
              </article>)}
              {current.repeat && !failure && <Button className="creation-repeat" variant="ghost" size="sm"
                disabled={busy || save.pending} onClick={() => void send("repeat")}><RotateCcw />重新生成</Button>}
              {status}
            </div>
            {composer}
          </section>
          <CreationPreview key={index} draft={current.draft} position={index} count={versions.length}
            busy={busy} saving={save.pending} loggedIn={!!owner}
            switchVersion={i => { setIndex(i); setFailure(null); }}
            rename={name => setVersions(list => list.map((version, i) => i !== index ? version : {
              ...version, draft: { ...version.draft, name },
            }))}
            create={() => void save.run()} />
        </div>
      )}
    </main>
  );
}
