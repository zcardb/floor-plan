import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft, Box, Camera, Check, ChevronDown, Download, Focus, House, Images,
  LayoutGrid, Loader2, MessageSquarePlus, Moon, RefreshCw, RotateCw, SlidersHorizontal, Sun, Trash2,
} from "lucide-react";
import { ErrorBoundary } from "@/components/error-boundary/error-boundary";
import { FurniturePicker } from "@/components/picker/furniture-picker";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EditorTooltip } from "@/components/ui/editor-tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { loadScene3D, type SceneHandle, type SceneOptions } from "@/features/scene-3d";
import { applyStyle, DECOR_STYLES, designStyle, styleSwatches, type DecorStyle } from "@/lib/floor-plan/decor-styles";
import type { Design, Layers } from "@/lib/floor-plan/types";
import { notify } from "@/lib/notify";
import { saveFile } from "@/lib/platform";
import { historyScope, renderHistory, updateHistory, type RenderRecord } from "../model/history";
import { changeView, qualityOptions, startingCamera, viewNames, type RenderCamera } from "../model/settings";
import "./render-studio.css";

const Scene = lazy(() => loadScene3D().then(module => ({ default: module.Scene3D })));
const layers: Layers = { labels: false, dims: false, furn: true, snap: false, grid: false, bearing: false };
const noop = () => {};

export interface RenderStudioProps {
  design: Design;
  projectId: string;
  projectName: string;
  ownerId?: string;
  styles?: DecorStyle[];
  initialRoomId?: string;
  request?: { style?: DecorStyle };
  onApplyStyle?: (style: DecorStyle) => void;
  onDiscuss?: (image: File, caption: string) => void;
}

function RenderImage({ record }: { record: RenderRecord }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const path = URL.createObjectURL(record.image);
    setUrl(path);
    return () => URL.revokeObjectURL(path);
  }, [record]);
  return url ? <img src={url} alt={record.caption} /> : null;
}

function Swatches({ style }: { style: DecorStyle }) {
  return <span className="render-swatch" aria-hidden>{styleSwatches(style).map((color, index) =>
    <i key={index} style={{ backgroundColor: color }} />)}</span>;
}

function Tool({ label, icon, onClick, disabled, pressed }: {
  label: string; icon: ReactNode; onClick: () => void; disabled?: boolean; pressed?: boolean;
}) {
  return <EditorTooltip label={label} disabled={disabled} side="top">
    <button type="button" aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>{icon}</button>
  </EditorTooltip>;
}

function Settings({ camera, change, night, setNight, hour, setHour }: {
  camera: RenderCamera; change: (patch: Partial<RenderCamera>) => void;
  night: boolean; setNight: (night: boolean) => void; hour: number; setHour: (hour: number) => void;
}) {
  return <Popover>
    <EditorTooltip label="光照与镜头" side="top">
      <PopoverTrigger asChild><button type="button" aria-label="光照与镜头"><SlidersHorizontal /></button></PopoverTrigger>
    </EditorTooltip>
    <PopoverContent className="render-settings" side="top" align="center" sideOffset={10} collisionPadding={10}>
      <header className="visual-popover-head"><h3>光照与镜头</h3>
        <button type="button" onClick={() => {
          setNight(false); setHour(10); change({ exposure: 1, fieldOfView: camera.mode === "interior" ? 62 : 45 });
        }}>重置</button>
      </header>
      <div className="render-segment" role="group" aria-label="时段">
        <button type="button" aria-pressed={!night} onClick={() => setNight(false)}><Sun />日景</button>
        <button type="button" aria-pressed={night} onClick={() => setNight(true)}><Moon />夜景</button>
      </div>
      <label>日照时间<output>{night ? "夜景" : hour + ":00"}</output>
        <input type="range" aria-label="日照时间" min={6} max={18} value={hour} disabled={night} onChange={e => setHour(Number(e.target.value))} />
      </label>
      <label>曝光<output>{Math.round(camera.exposure * 100)}%</output>
        <input type="range" aria-label="曝光" min={50} max={170} step={5} value={camera.exposure * 100}
          onChange={e => change({ exposure: Number(e.target.value) / 100 })} />
      </label>
      <label>视野<output>{camera.fieldOfView}°</output>
        <input type="range" aria-label="视野" min={30} max={95} value={camera.fieldOfView}
          onChange={e => change({ fieldOfView: Number(e.target.value) })} />
      </label>
    </PopoverContent>
  </Popover>;
}

export default function RenderStudio(props: RenderStudioProps) {
  const scope = historyScope(props.projectId, props.ownerId);
  return <Workspace key={scope} {...props} scope={scope} />;
}

function Workspace({ design, scope, projectName, styles = [], initialRoomId, request, onApplyStyle, onDiscuss }: RenderStudioProps & { scope: string }) {
  const confirm = useConfirm();
  const scene = useRef<SceneHandle>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [generation, setGeneration] = useState(0);
  const [camera, setCamera] = useState(() => startingCamera(design.rooms, initialRoomId));
  const [hour, setHour] = useState(10), [night, setNight] = useState(false);
  const [resolution, setResolution] = useState<number>(1920);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<RenderRecord[]>([]);
  const [browsing, setBrowsing] = useState(false);
  const [preview, setPreview] = useState<RenderRecord | null>(null);
  const current = designStyle(design);
  const [chosen, choose] = useState(request?.style ?? current);
  const lastRequest = useRef(request);
  useEffect(() => {
    if (lastRequest.current !== request) {
      lastRequest.current = request;
      choose(request?.style ?? current);
      setPreview(null);
      setBrowsing(false);
    }
  }, [request, current]);
  const available = useMemo(() => {
    const unique = new Map([...DECOR_STYLES, ...styles, current].map(item => [item.id, item]));
    return Array.from(unique.values()).map(item => ({
      id: item.id, label: item.name, hint: item.summary, group: item.category ?? "其它", visual: <Swatches style={item} />,
      keywords: [item.summary], style: item,
    }));
  }, [styles, current]);
  const working = useMemo(() => applyStyle(design, chosen), [design, chosen]);
  const options = useMemo<SceneOptions>(() => ({
    mode: "orbit", cut: camera.mode === "iso", photo: camera, night, hour,
  }), [camera, night, hour]);
  const room = design.rooms.find(r => r.id === camera.roomId);
  const change = (patch: Partial<RenderCamera>) => setCamera(c => ({ ...c, ...patch }));
  const reset = () => change({ angle: 1, fieldOfView: camera.mode === "interior" ? 62 : 45, reset: camera.reset + 1 });
  const ready = status === "ready";
  const fail = () => setStatus("failed");

  useEffect(() => {
    let active = true;
    renderHistory(scope).then(records => {
      if (active) setHistory(old => old.length ? old : records);
    }).catch(() => { if (active) notify.warning("本机历史不可用，效果图请及时下载"); });
    return () => { active = false; };
  }, [scope]);

  const shoot = async () => {
    if (!ready || !scene.current || saving) return;
    setSaving(true);
    const caption = [room?.name ?? "全屋", viewNames[camera.mode], chosen.name, night ? "夜景" : hour + ":00"].join(" · ");
    try {
      const image = await scene.current.shot(resolution);
      const createdAt = Date.now();
      const record: RenderRecord = {
        id: crypto.randomUUID(), caption, image, createdAt,
        fileName: [projectName, room?.name ?? "全屋", chosen.name, createdAt].join("-").replace(/[\\/:*?"<>|]/g, "-") + ".png",
      };
      setPreview(record);
      try {
        setHistory(await renderHistory(scope, { add: record }));
      } catch {
        setHistory(old => updateHistory(old, { add: record }));
        notify.warning("图片已生成，但未保存到本机历史，请及时下载");
      }
    } catch (err) {
      notify.error("渲染失败", err);
    } finally {
      setSaving(false);
    }
  };
  const remove = async (record: RenderRecord) => {
    if (!await confirm({ title: "删除这张效果图？", description: "仅删除本机历史中的成片，不会修改方案。", confirmText: "删除", tone: "destructive" })) return;
    try {
      setHistory(await renderHistory(scope, { remove: record.id }));
      setPreview(null);
    } catch (error) {
      notify.error("删除失败", error);
    }
  };
  const apply = async () => {
    if (!onApplyStyle || chosen.id === current.id) return;
    if (!await confirm({ title: "应用「" + chosen.name + "」到当前方案？", description: "只改变 3D 风格，平面图、家具清单和造价不变。", confirmText: "应用风格" })) return;
    onApplyStyle(chosen);
    notify.success("已应用「" + chosen.name + "」");
  };
  return (
    <section className="render-studio" aria-label="实时渲染" onKeyDown={e => e.stopPropagation()}>
      <ErrorBoundary key={generation} onError={fail} fallback={null}>
        <Suspense fallback={null}>
          <Scene ref={scene} readOnly design={working} options={options} layers={layers} selection={null}
            onNoInterior={() => {
              setCamera(previous => changeView(previous, "iso"));
              notify.info("该空间没有合适的室内机位，已切换为斜视");
            }}
            select={noop} commit={noop} add={noop} onAnchor={noop} exitWalk={noop} onReady={() => setStatus("ready")} onError={fail} />
        </Suspense>
      </ErrorBoundary>
      {status === "loading" && <div className="render-state" role="status"><Loader2 className="animate-spin" />正在构建场景…</div>}
      {status === "failed" && <div className="render-state" role="alert">无法显示 3D 场景
        <button type="button" onClick={() => { setStatus("loading"); setGeneration(generation + 1); }}><RefreshCw />重新加载</button>
      </div>}
      {preview && <div className="render-proof"><RenderImage key={preview.id} record={preview} /></div>}
      <div className="render-top">
        {preview ? <div className="render-bar">
          <button type="button" onClick={() => setPreview(null)}><ArrowLeft />返回取景</button>
          <span className="render-caption">{preview.caption}</span>
        </div> : <div className="render-bar">
          <FurniturePicker label="选择空间" selectedId={camera.roomId || "all"} compact grouped={false}
            placeholder="搜索房间…" items={[{ id: "all", label: "全屋", group: "" }, ...design.rooms.map(r => ({ id: r.id, label: r.name, group: "" }))]}
            onPick={item => setCamera(changeView(camera, item.id === "all" ? "iso" : "interior", item.id === "all" ? "" : item.id))}>
            <button type="button" className="render-room" aria-label={"选择空间：" + (room?.name ?? "全屋")}>
              <House /><span>{room?.name ?? "全屋"}</span><ChevronDown />
            </button>
          </FurniturePicker>
          <i className="render-rule" />
          <div className="render-segment" role="group" aria-label="取景方式">
            {(["interior", "iso", "top"] as const).map(mode =>
              <button type="button" key={mode} disabled={mode === "interior" && !room}
                aria-pressed={camera.mode === mode} onClick={() => setCamera(changeView(camera, mode))}>
                {mode === "interior" ? <Camera /> : mode === "iso" ? <Box /> : <LayoutGrid />}
                {viewNames[mode]}
              </button>)}
          </div>
        </div>}
        <Popover open={browsing} onOpenChange={setBrowsing}>
          <PopoverTrigger asChild>
            <button type="button" className="render-bar render-history" aria-label="本机效果图历史">
              <Images /><span>历史</span>{history.length > 0 && <b>{history.length}</b>}
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" sideOffset={8} collisionPadding={10} className="render-gallery">
            <header className="visual-popover-head"><h3>本机效果图</h3><span>最近 12 张</span></header>
            {!history.length ? <p>暂无效果图</p> : <div className="render-gallery-grid">
              {history.map(record => <button type="button" key={record.id} onClick={() => { setPreview(record); setBrowsing(false); }}>
                <RenderImage record={record} />
                <span>{record.caption}</span>
                <small>{new Date(record.createdAt).toLocaleString("zh-CN")}</small>
              </button>)}
            </div>}
          </PopoverContent>
        </Popover>
      </div>
      {preview ? <div className="render-bottom render-bar">
        <Tool label="删除效果图" icon={<Trash2 />} disabled={saving} onClick={() => void remove(preview)} />
        {onDiscuss && <button type="button" onClick={() => onDiscuss(new File([preview.image], preview.fileName, { type: "image/png" }), preview.caption)}>
          <MessageSquarePlus />添加到对话
        </button>}
        <button type="button" className="render-primary" onClick={() => {
          if (saveFile(preview.image, preview.fileName).kind === "blocked") notify.info("请长按效果图保存到相册");
        }}><Download />下载</button>
      </div> : <div className="render-bottom render-bar">
        <FurniturePicker label="装修风格" placeholder="搜索风格…" heading={{ title: "装修风格", meta: available.length + " 套" }}
          items={available} selectedId={chosen.id} onPick={item => {
            const next = available.find(s => s.id === item.id);
            if (next) choose(next.style);
          }}>
          <button type="button" className="render-style" aria-label={"装修风格：" + chosen.name}>
            <Swatches style={chosen} /><span>{chosen.name}</span><ChevronDown />
          </button>
        </FurniturePicker>
        {onApplyStyle && chosen.id !== current.id && <Tool label="应用风格到方案" icon={<Check />} onClick={() => void apply()} />}
        <i className="render-rule" />
        <div className="render-camera-tools">
          {camera.mode === "interior" && <Tool label="切换机位" icon={<RotateCw />} onClick={() => change({ angle: (camera.angle + 1) % 4 })} />}
          <Tool label="重置机位" icon={<Focus />} onClick={reset} />
          <Settings camera={camera} change={change} night={night} setNight={setNight} hour={hour} setHour={setHour} />
        </div>
        <i className="render-rule" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild><button type="button" aria-label={"输出长边 " + resolution + " 像素"}>{resolution}px<ChevronDown /></button></DropdownMenuTrigger>
          <DropdownMenuContent className="toolbar-menu" align="end" side="top" sideOffset={8}>
            <DropdownMenuLabel className="project-menu-heading">输出长边</DropdownMenuLabel>
            {qualityOptions.map(edge => <DropdownMenuItem key={edge} onSelect={() => setResolution(edge)} data-active={resolution === edge || undefined}>
              {edge}px {edge === resolution && <Check />}
            </DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
        <button type="button" className="render-primary" disabled={saving || !ready} onClick={() => void shoot()}>
          {saving ? <Loader2 className="animate-spin" /> : <Camera />}{saving ? "渲染中" : "生成效果图"}
        </button>
      </div>}
    </section>
  );
}
