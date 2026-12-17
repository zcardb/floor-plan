import { useState } from "react";
import { ArrowRight, ChevronLeft, ChevronRight, FilePlus2 } from "lucide-react";
import { PlanThumbnail } from "@/components/plan-thumbnail/plan-thumbnail";
import { Button } from "@/components/ui/button";
import { EditorTooltip } from "@/components/ui/editor-tooltip";
import { Input } from "@/components/ui/input";
import { area } from "@/lib/floor-plan/geometry";
import type { HomeDraft } from "./creation-home";

interface Props {
  draft: HomeDraft;
  position: number;
  count: number;
  busy: boolean;
  saving: boolean;
  loggedIn: boolean;
  switchVersion: (index: number) => void;
  rename: (name: string) => void;
  create: () => void;
}

export function CreationPreview({ draft, position, count, busy, saving, loggedIn, switchVersion, rename, create }: Props) {
  const { design, notes } = draft;
  const rooms = design.rooms.filter(room => room.counted !== false);
  const total = rooms.reduce((sum, room) => sum + area(room), 0);
  const [focus, setFocus] = useState("");
  const disabled = busy || saving;
  return <section className="creation-preview" aria-label="户型草稿">
    <div className="creation-version">
      <Input aria-label="项目名称" value={draft.name} onChange={event => rename(event.target.value)}
        disabled={disabled} placeholder="项目名称" maxLength={100} />
      <div>
        <EditorTooltip label="上一个版本" disabled={position <= 0 || disabled}>
          <Button size="icon" variant="ghost" disabled={position <= 0 || disabled} onClick={() => switchVersion(position - 1)}
            aria-label="上一个版本"><ChevronLeft /></Button>
        </EditorTooltip>
        <span>版本 {position + 1} / {count}</span>
        <EditorTooltip label="下一个版本" disabled={position >= count - 1 || disabled}>
          <Button size="icon" variant="ghost" disabled={position >= count - 1 || disabled} onClick={() => switchVersion(position + 1)}
            aria-label="下一个版本"><ChevronRight /></Button>
        </EditorTooltip>
      </div>
    </div>
    <div className="creation-paper">
      <PlanThumbnail design={design} label={`${draft.name} 平面图`} focusRoomId={focus || undefined} />
    </div>
    {rooms.length > 1 && rooms.length <= 20 && <div className="creation-rooms" aria-label="房间预览">
      {rooms.map(room =>
        <button type="button" key={room.id} aria-pressed={room.id === focus} onClick={() => setFocus(room.id === focus ? "" : room.id)}>
          {room.name} · {area(room).toFixed(1)} m²
        </button>)}
    </div>}
    {!!notes?.length && <details className="creation-notes">
      <summary>待核对事项 · {notes.length}</summary>
      <ul>{notes.map((note, i) => <li key={i}>{note}</li>)}</ul>
    </details>}
    <div className="creation-accept">
      <span>净面积 {total.toFixed(1)} m² · {rooms.length} 个空间 · {design.furniture.length} 件家具</span>
      <Button loading={saving} disabled={busy || !draft.name.trim()} onClick={create}>
        {!saving && <FilePlus2 />}{loggedIn ? "创建项目" : "登录后创建"}<ArrowRight />
      </Button>
    </div>
  </section>;
}
