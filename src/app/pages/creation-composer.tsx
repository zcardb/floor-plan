import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUp, FileText, Paperclip, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EditorTooltip } from "@/components/ui/editor-tooltip";
import { Textarea } from "@/components/ui/textarea";
import { ImagePreview } from "@/features/ai-design";
import { CREATION_ACCEPT, extension, isPhoto } from "./creation-files";

const prompts = [
  "90 ㎡ 两室两厅，客餐厅连通，主卧朝南并预留婴儿床。",
  "12 m × 10 m 三室两厅两卫，主卧套房，动静分区，保留南向采光。",
];

function Attachment({ file, remove, disabled }: { file: File; remove: () => void; disabled: boolean }) {
  const [src, setSrc] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!isPhoto(file)) return;
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <li>
    {src ? <EditorTooltip label="预览图片"><button type="button" aria-label={`预览 ${file.name}`} onClick={() => setOpen(true)}>
      <img src={src} alt={file.name} />
    </button></EditorTooltip> : <FileText size={18} />}
    <span title={file.name}>{file.name}</span>
    <EditorTooltip label="移除附件"><button type="button" disabled={disabled} aria-label={`移除 ${file.name}`} onClick={remove}><X size={14} /></button></EditorTooltip>
    {open && <Suspense fallback={null}><ImagePreview src={src} alt={file.name} onClose={() => setOpen(false)} /></Suspense>}
  </li>;
}

interface Props {
  text: string;
  setText: (value: string) => void;
  files: File[];
  add: (files: File[]) => void;
  remove: (index: number) => void;
  busy: boolean;
  disabled: boolean;
  hasDraft: boolean;
  send: () => void;
  stop: () => void;
  action: string;
  tools?: ReactNode;
}

export function CreationComposer({ text, setText, files, add, remove, busy, disabled, hasDraft, send, stop, action, tools }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const [dragging, setDragging] = useState(false);
  const locked = busy || disabled;
  const empty = !text.trim() && !files.length;
  const over = text.length > 2000;
  const blocked = disabled || empty || over;
  return <div className="creation-entry">
    <div className="creation-composer" data-dragging={dragging || undefined}
      onDragOver={event => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        if (!locked) setDragging(true);
      }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={event => {
        event.preventDefault();
        setDragging(false);
        if (!locked) add(Array.from(event.dataTransfer.files));
      }}
      onPaste={event => {
        if (locked || !event.clipboardData.files.length) return;
        event.preventDefault();
        add(Array.from(event.clipboardData.files));
      }}>
      {files.length > 0 && <ul className="creation-files" aria-label="已添加的文件">
        {files.map((file, i) => <Attachment key={i + file.name} file={file} remove={() => remove(i)} disabled={locked} />)}
      </ul>}
      <Textarea ref={area} aria-label="设计需求" rows={hasDraft ? 2 : 3} disabled={locked} value={text}
        placeholder={hasDraft ? "还想调整哪些地方？" : "描述户型尺寸、房间数量和设计需求，或上传图纸…"}
        onChange={event => setText(event.target.value)} onKeyDown={event => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          if (!blocked && !locked) send();
        }} />
      <div className="creation-actions">
        <input type="file" multiple accept={CREATION_ACCEPT} ref={input} hidden onChange={event => {
          const values = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (values.length) add(values);
        }} />
        <EditorTooltip label="添加图片、PDF、DXF 或 JSON" side="top">
          <Button className="creation-attach" variant="ghost" size="sm" disabled={locked} onClick={() => input.current?.click()} aria-label="添加附件">
            <Paperclip /><span>添加附件</span>
          </Button>
        </EditorTooltip>
        {tools}
        <div className="creation-send">
          {busy ? (
            <EditorTooltip label="停止生成" side="top">
              <Button size="icon" aria-label="停止生成" onClick={stop}><Square size={13} fill="currentColor" /></Button>
            </EditorTooltip>
          ) : (
            <EditorTooltip label={action} side="top" shortcut={blocked ? undefined : "Enter"} disabled={blocked}>
              <Button size="icon" aria-label={action} disabled={blocked} onClick={send}><ArrowUp /></Button>
            </EditorTooltip>
          )}
        </div>
      </div>
    </div>
    {over && <p role="alert" className="creation-problem">需求最多 2,000 字，当前 {text.length} 字</p>}
    {files[0] && extension(files[0]) === "pdf" && <p className="creation-file-note">PDF 仅读取前 3 页</p>}
    {!hasDraft && !text && !files.length && !busy && <div className="creation-suggestions">
      {prompts.map(prompt => <button key={prompt} disabled={disabled} type="button" onClick={() => {
        setText(prompt);
        area.current?.focus();
      }}>{prompt}</button>)}
    </div>}
  </div>;
}
