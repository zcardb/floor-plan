import { useState } from "react";
import { ArrowRight, FilePlus2 } from "lucide-react";
import { PlanThumbnail } from "@/components/plan-thumbnail/plan-thumbnail";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { area } from "@/lib/floor-plan/geometry";
import type { HomeDraft } from "./creation-home";

interface Props {
  draft: HomeDraft;
  saving: boolean;
  loggedIn: boolean;
  rename: (name: string) => void;
  create: () => void;
}

export function CreationPreview({ draft, saving, loggedIn, rename, create }: Props) {
  const { design, notes } = draft;
  const rooms = design.rooms.filter(room => room.counted !== false);
  const total = rooms.reduce((sum, room) => sum + area(room), 0);
  const [focus, setFocus] = useState("");
  return <section className="creation-preview" aria-label="本地图纸预览">
    <div className="creation-name">
      <Input aria-label="项目名称" value={draft.name} onChange={event => rename(event.target.value)}
        disabled={saving} placeholder="项目名称" maxLength={100} />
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
      <Button loading={saving} disabled={!draft.name.trim()} onClick={create}>
        {!saving && <FilePlus2 />}{loggedIn ? "创建项目" : "登录后创建"}<ArrowRight />
      </Button>
    </div>
  </section>;
}
