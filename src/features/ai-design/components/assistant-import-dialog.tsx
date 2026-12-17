import { useRef, useState } from "react";
import { FileUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { parseAssistantSkill, SKILL_MAX_BYTES } from "../model/assistant-skill";

export function AssistantImportDialog({ onClose, onImport }: {
  onClose: () => void;
  onImport: (draft: ReturnType<typeof parseAssistantSkill>) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function read(selected: File) {
    setError("");
    if (!selected.name.toLowerCase().endsWith(".md")) return setError("请选择 Markdown 文件");
    if (selected.size > SKILL_MAX_BYTES) return setError("SKILL.md 不能超过 64 KB");
    setLoading(true);
    try {
      setSource(new TextDecoder("utf-8", { fatal: true }).decode(await selected.arrayBuffer()));
    } catch {
      setError("文件读取失败，请选择 UTF-8 文本文件");
    } finally {
      setLoading(false);
    }
  }
  function preview() {
    try {
      onImport(parseAssistantSkill(source));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法解析 SKILL.md");
    }
  }
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="assistant-dialog">
        <DialogHeader>
          <DialogTitle>导入 SKILL.md</DialogTitle>
          <DialogDescription>仅导入名称、描述和正文，不会执行脚本、授予工具权限或下载关联文件。请在保存前核对提示词。</DialogDescription>
        </DialogHeader>
        <div className="assistant-source-head">
          <Label htmlFor="assistant-skill">文件内容</Label>
          <input hidden type="file" accept=".md" ref={file} onChange={event => {
            const selected = event.target.files?.[0];
            event.target.value = "";
            if (selected) void read(selected);
          }} />
          <Button type="button" variant="outline" disabled={loading} onClick={() => file.current?.click()}>
            <FileUp size={15} />选择文件
          </Button>
        </div>
        <Textarea id="assistant-skill" className="assistant-source" rows={12} value={source}
          placeholder="粘贴 SKILL.md 全文…" disabled={loading}
          onChange={event => { setSource(event.target.value); setError(""); }} />
        {error && <p className="form-error" role="alert">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>取消</Button>
          <Button type="button" disabled={!source.trim() || loading} onClick={preview}>预览并编辑</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
