import { area, bbox, blockFurnitureMove, inRoom } from "@/lib/floor-plan/geometry";
import { overlaps, passageBlocker, problemOf, roomLayout, violationsOf } from "@/lib/floor-plan/layout-rules";
import { isStairs } from "@/lib/floor-plan/stairs";
import type { Design, Furniture } from "@/lib/floor-plan/types";
import { parseDesignEdits, type DesignEdit } from "./design-edits";

export type { DesignEdit };
export { parseDesignEdits };
export type DesignResult = { ok: boolean; message: string };
export type DesignSnapshot = ReturnType<typeof designSnapshot>;

/** 截断前把被评论的对象提前，不改变原方案的图层顺序。只传必要字段，排除素材链接、价格与自定义目录。 */
export function designSnapshot(design: Design, priorityIds: readonly string[] = []) {
  const priority = new Set(priorityIds);
  const select = <T extends { id: string }>(items: T[], limit: number) => {
    if (!priority.size) return items.slice(0, limit);
    const first = items.filter((item) => priority.has(item.id));
    return first.concat(items.filter((item) => !priority.has(item.id))).slice(0, limit);
  };
  // Worker 上限 50000 字符。给外层键、分隔符预留空间，超长单项不裁剪 ID。
  let remaining = 49900;
  const fits = (item: unknown) => {
    const size = JSON.stringify(item).length + 1;
    if (size > remaining) return false;
    remaining -= size;
    return true;
  };
  // 复杂导入图纸跳过逐边采样，常规户型的布局约束每个房间只算一次。
  const inspect = design.rooms.length <= 50 && design.walls.length <= 200 && design.openings.length <= 100;
  const layouts = new Map<string, ReturnType<typeof roomLayout>>();
  const rooms = select(design.rooms, 50).map((room) => {
    const layout = inspect ? roomLayout(design, room) : undefined;
    if (layout) layouts.set(room.id, layout);
    return {
      id: room.id, name: room.name, areaM2: Number(area(room).toFixed(2)), bounds: bbox(room.rings[0]),
      doors: layout?.doors.map(([x, y]) => [Math.round(x), Math.round(y)]),
    };
  }).filter(fits);
  const furniture = select(design.furniture, 100).map((item) => {
    const { id, type, name, cx, cy, w, d, rot, color, groupId } = item;
    const roomId = design.rooms.find((room) => inRoom([cx, cy], room))?.id;
    const layout = roomId && layouts.get(roomId);
    const conflicts = layout ? violationsOf(item, layout).map(problemOf) : [];
    return { id, type, name, cx, cy, w, d, rot, color, groupId, roomId, conflicts: conflicts.length ? conflicts : undefined };
  }).filter(fits);
  return {
    unit: "mm" as const, rooms, furniture,
    truncated: !inspect || rooms.length < design.rooms.length || furniture.length < design.furniture.length,
  };
}

/** 仅用于检测手动修改，不是鉴权凭据。按固定字段顺序计算，避免刷新后 JSON 键顺序变化导致误报。 */
export function designRevision(design: Design): number {
  const data = JSON.stringify([design.rooms, design.furniture, design.walls, design.openings, design.demolished], [
    "id", "name", "rings", "type", "color", "cx", "cy", "w", "d", "rot", "height", "groupId",
    "a", "b", "thickness", "kind", "wallId", "offset", "width", "doorType", "hinge", "swingSide", "sill",
  ]);
  let hash = 2166136261;
  for (let i = 0; i < data.length; i++) hash = Math.imul(hash ^ data.charCodeAt(i), 16777619);
  return hash >>> 0;
}

function movementProblem(design: Design, moved: Furniture[]): string | null {
  const checked = new Map<string, ReturnType<typeof roomLayout>>();
  for (const item of moved) {
    const room = design.rooms.find((r) => inRoom([item.cx, item.cy], r));
    if (!room) return item.name + "移出了房间";
    const layout = checked.get(room.id) ?? roomLayout(design, room);
    const issue = violationsOf(item, layout)[0];
    if (issue) return item.name + problemOf(issue);
    const collision = design.furniture.find((other) => other.id !== item.id && overlaps(item, other));
    if (collision) return item.name + "与" + collision.name + "重叠";
    if (checked.has(room.id)) continue;
    checked.set(room.id, layout);
    const inside = design.furniture.filter((f) => inRoom([f.cx, f.cy], room));
    const blocker = passageBlocker(inside, layout);
    if (blocker) return blocker.name + "挡住了房间通道";
  }
  return null;
}

/** 用户确认后才调用。先构造候选方案，再按最终位置整体验证；任何一项失败都不产生撤销记录。 */
export function applyDesignEdits(
  design: Design,
  revision: number,
  edits: DesignEdit[],
  commit: (next: Design, before: Design) => void,
): DesignResult {
  const reject = (message: string) => ({ ok: false, message });
  if (designRevision(design) !== revision) return reject("方案已变化，已保留你的修改。请基于最新方案重新提问。");
  const changes = parseDesignEdits(edits);
  if (!changes) return reject("修改内容无效，未更改方案。");
  const next = { ...design, rooms: [...design.rooms], furniture: [...design.furniture] };
  const moved: Furniture[] = [];
  let count = 0;
  for (const edit of changes) {
    if (edit.kind === "room") {
      const index = next.rooms.findIndex((room) => room.id === edit.id);
      if (index < 0) return reject("找不到目标房间，未更改方案。");
      if (edit.name === next.rooms[index].name) continue;
      next.rooms[index] = { ...next.rooms[index], name: edit.name };
    } else {
      const index = next.furniture.findIndex((f) => f.id === edit.id);
      const item = next.furniture[index];
      if (!item) return reject("找不到目标家具，未更改方案。");
      const changed = { ...item, name: edit.name ?? item.name, color: edit.color ?? item.color };
      if (edit.dx || edit.dy) {
        if (item.groupId || isStairs(item)) return reject("组合中的家具或楼梯不能单独移动，未更改方案。");
        changed.cx += edit.dx ?? 0;
        changed.cy += edit.dy ?? 0;
        const [x, y] = blockFurnitureMove(item, [item.cx, item.cy], [changed.cx, changed.cy], design);
        if (x !== changed.cx || y !== changed.cy) return reject(item.name + "与墙体重叠，未更改方案。");
        moved.push(changed);
      } else if (changed.name === item.name && changed.color === item.color) continue;
      next.furniture[index] = changed;
    }
    count++;
  }
  if (!count) return reject("与当前方案一致，无需修改。");
  const problem = movementProblem(next, moved);
  if (problem) return reject(problem + "，未更改方案。");
  commit(next, design);
  return { ok: true, message: "已修改 " + count + " 个对象，可一次撤销。" };
}
