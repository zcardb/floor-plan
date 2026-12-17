import { Suspense, useEffect, useState, type ButtonHTMLAttributes } from "react";
import { ImagePlus, X } from "lucide-react";
import { EditorTooltip } from "@/components/ui/editor-tooltip";
import { ImagePreview } from "@/features/ai-design";
import type { CommentImage } from "../model/comments";

export function ChatButton({ label, hint = label, shortcut, className = "clover-icon-button", ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { label: string; hint?: string; shortcut?: string }) {
  return (
    <EditorTooltip label={hint} shortcut={shortcut} side="top" disabled={props.disabled}>
      <button type="button" aria-label={label} className={className} {...props} />
    </EditorTooltip>
  );
}

type Image = File | CommentImage | string;

function Thumbnail({ image, index, remove }: { image: Image; index: number; remove?: () => void }) {
  const [localUrl, setLocalUrl] = useState("");
  const [preview, setPreview] = useState(false);
  const name = typeof image === "string" ? `图片 ${index + 1}` : image.name;
  const src = typeof image === "string" ? image : "url" in image ? image.url : localUrl;

  useEffect(() => {
    if (typeof image === "string" || "url" in image) return;
    const url = URL.createObjectURL(image);
    setLocalUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);

  if (!/^(blob:|data:image\/(jpeg|png|webp|gif);base64,)/i.test(src)) return null;
  return (
    <span className="clover-thumb-wrap">
      <ChatButton label={`预览 ${name}`} hint="放大预览" className="clover-thumb" onClick={() => setPreview(true)}>
        <img src={src} alt={name} loading="lazy" />
      </ChatButton>
      {remove && (
        <ChatButton label={`移除图片 ${name}`} hint="移除图片" className="clover-thumb-remove" onClick={remove}>
          <X size={12} />
        </ChatButton>
      )}
      {preview && <Suspense fallback={null}><ImagePreview src={src} alt={name} onClose={() => setPreview(false)} /></Suspense>}
    </span>
  );
}

export function Images({ images, onRemove }: { images?: Image[]; onRemove?: (index: number) => void }) {
  if (!images?.length) return null;
  return (
    <div className="clover-thumbs">
      {images.map((image, i) => (
        <Thumbnail key={typeof image === "string" ? i : "id" in image ? image.id : `${i}-${image.name}`} image={image} index={i}
          remove={onRemove && (() => onRemove(i))} />
      ))}
    </div>
  );
}

export function DropHint() {
  return <div className="clover-drop-hint"><ImagePlus size={16} />松开添加图片</div>;
}
