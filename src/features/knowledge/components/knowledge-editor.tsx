import { lazy, Suspense, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useAsyncAction } from "@/hooks/use-async-action";
import { errorMessage } from "@/lib/notify";
import type { KnowledgeInput, KnowledgeKind } from "../types";
import { characterCount, fieldProblem, kinds, limits, parseTags } from "./knowledge-fields";

const KnowledgePreview = lazy(() => import("./knowledge-preview"));

export interface EditorDraft {
  initial: KnowledgeInput;
  imported?: boolean;
  preview?: boolean;
}

export function KnowledgeEditor({ draft, onDirty, onSave, onClose }: {
  draft: EditorDraft;
  onDirty: (dirty: boolean) => void;
  onSave: (entry: KnowledgeInput) => Promise<void>;
  onClose: () => void;
}) {
  const confirm = useConfirm();
  const { initial, imported, preview } = draft;
  const [value, setValue] = useState(initial);
  const [labels, setLabels] = useState(initial.tags.join("，"));
  const [tried, setTried] = useState(false);
  const [failure, setFailure] = useState("");
  const input = { ...value, tags: parseTags(labels) };
  const problem = fieldProblem(input);
  const length = characterCount(value.body);
  const dirty = !!imported || value.title !== initial.title || value.kind !== initial.kind ||
    value.body !== initial.body || value.enabled !== initial.enabled || labels !== initial.tags.join("，");
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);
  const update = (partial: Partial<KnowledgeInput>) => {
    setFailure("");
    setValue(current => ({ ...current, ...partial }));
  };
  const submit = useAsyncAction(async () => {
    setTried(true);
    if (problem) return;
    setFailure("");
    try {
      await onSave({ ...input, title: input.title.trim() });
      onClose();
    } catch (cause) {
      setFailure(errorMessage(cause, "保存失败，请重试"));
    }
  });
  const close = async () => {
    if (submit.pending) return;
    if (dirty && !await confirm({
      title: "放弃未保存的知识？",
      description: "本次编辑尚未保存，关闭后将丢弃更改。",
      cancelText: "继续编辑",
      confirmText: "放弃更改",
      tone: "destructive",
    })) return;
    onClose();
  };
  const invalid = tried || imported || length > limits.body || characterCount(value.title) > limits.title ||
    input.tags.length > limits.tags || input.tags.some(tag => characterCount(tag) > limits.tag);

  return (
    <Dialog open onOpenChange={open => { if (!open) void close(); }}>
      <DialogContent className="knowledge-dialog">
        <DialogHeader>
          <DialogTitle>{initial.id ? "编辑知识" : imported ? "导入知识" : "新建知识"}</DialogTitle>
          <DialogDescription className="sr-only">个人知识条目</DialogDescription>
        </DialogHeader>
        <form onSubmit={event => { event.preventDefault(); void submit.run(); }}>
          <fieldset disabled={submit.pending} className="knowledge-fields">
            <div className="knowledge-meta">
              <div className="cms-field">
                <Label htmlFor="knowledge-title">标题</Label>
                <Input id="knowledge-title" value={value.title} placeholder="例如：客厅通道宽度规范"
                  onChange={event => update({ title: event.target.value })} />
              </div>
              <div className="cms-field">
                <Label htmlFor="knowledge-kind">分类</Label>
                <Select value={value.kind} disabled={submit.pending} onValueChange={kind => update({ kind: kind as KnowledgeKind })}>
                  <SelectTrigger id="knowledge-kind"><SelectValue /></SelectTrigger>
                  <SelectContent>{Object.entries(kinds).map(([kind, name]) => <SelectItem key={kind} value={kind}>{name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div className="cms-field">
              <Label htmlFor="knowledge-tags">标签 <span>逗号分隔，最多 {limits.tags} 个</span></Label>
              <Input id="knowledge-tags" placeholder="客厅，动线，家具" value={labels}
                onChange={event => { setFailure(""); setLabels(event.target.value); }} />
            </div>
            <Tabs defaultValue={preview ? "preview" : "edit"}>
              <div className="knowledge-body-head">
                <TabsList aria-label="正文模式">
                  <TabsTrigger value="edit">编辑</TabsTrigger>
                  <TabsTrigger value="preview">预览</TabsTrigger>
                </TabsList>
                <span data-invalid={length > limits.body || undefined}>{length} / {limits.body} 字</span>
              </div>
              <TabsContent value="edit">
                <Textarea aria-label="知识正文" value={value.body} rows={10}
                  placeholder="输入正文，支持 Markdown" onChange={event => update({ body: event.target.value })} />
              </TabsContent>
              <TabsContent value="preview">
                {value.body.trim() ? <Suspense fallback={<p className="knowledge-preview">{value.body}</p>}>
                  <KnowledgePreview text={value.body} />
                </Suspense> : <p className="knowledge-preview">暂无正文</p>}
              </TabsContent>
            </Tabs>
            {(failure || invalid && problem) && <p role="alert" className="knowledge-problem">{failure || problem}</p>}
          </fieldset>
          <DialogFooter className="knowledge-footer">
            <label className="knowledge-toggle">
              <Switch aria-label="启用知识" checked={value.enabled} disabled={submit.pending}
                onCheckedChange={enabled => update({ enabled })} />{value.enabled ? "已启用" : "已停用"}
            </label>
            <Button type="button" variant="outline" disabled={submit.pending} onClick={() => void close()}>取消</Button>
            <Button type="submit" loading={submit.pending} disabled={!!initial.id && !dirty}>{initial.id ? "保存" : imported ? "确认导入" : "创建"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
