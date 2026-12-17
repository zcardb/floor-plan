import { catalogIdOf, library } from "@/lib/floor-plan/catalog";
import { floorMaterialsOf } from "@/lib/floor-plan/floor-materials";
import { aabb, area, bbox, inRing, inRoom, length, wallPoly } from "@/lib/floor-plan/geometry";
import { footprintCorners } from "@/lib/floor-plan/room-fit";
import {
  BACK_RATIO, BACK_REQUIRED_TYPES, clipArea, furnitureHeight, overlaps, passageBlocker, problemOf, roomLayout, violationsOf,
  type RoomLayout,
} from "@/lib/floor-plan/layout-rules";
import { isStairs } from "@/lib/floor-plan/stairs";
import { uid, type Design, type Furniture, type Point, type Room } from "@/lib/floor-plan/types";
import { parseDesignEdits, type DesignEdit } from "./design-edits";

export type { DesignEdit };
export { parseDesignEdits };
export type DesignResult = { ok: boolean; message: string };
export type DesignSnapshot = ReturnType<typeof designSnapshot>;

const availableFurniture = (design: Design) => [...library, ...(design.customCatalog ?? [])].filter(item => !isStairs(item));
const locked = (item: Furniture) => !!item.groupId || isStairs(item);

/** 截断前把被评论的对象提前。只传编辑必需的字段，不传价格、素材链接或模型文件。 */
export function designSnapshot(design: Design, priorityIds: readonly string[] = []) {
  const priority = new Set(priorityIds);
  const select = <T extends { id: string }>(items: T[], limit: number) => {
    if (!priority.size) return items.slice(0, limit);
    const first = items.filter((item) => priority.has(item.id));
    return first.concat(items.filter((item) => !priority.has(item.id))).slice(0, limit);
  };
  // Worker 上限 50000 字符。给外层键、分隔符预留空间，超长单项不裁剪 ID。
  let remaining = 49750;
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
      id: room.id, name: room.name, mat: room.mat, areaM2: Number(area(room).toFixed(2)), bounds: bbox(room.rings[0]),
      doors: layout?.doors.map(([x, y]) => [Math.round(x), Math.round(y)]),
    };
  }).filter(fits);
  const furniture = select(design.furniture, 100).map((item) => {
    const { id, type, name, cx, cy, w, d, rot, color, groupId } = item;
    const roomId = design.rooms.find((room) => inRoom([cx, cy], room))?.id;
    const layout = roomId && layouts.get(roomId);
    const conflicts = layout ? violationsOf(item, layout).map(problemOf) : [];
    return {
      id, type, name, cx, cy, w, d, height: furnitureHeight(item), rot, color, groupId, roomId,
      geometryLocked: locked(item), mustBackToWall: BACK_REQUIRED_TYPES.has(type), conflicts: conflicts.length ? conflicts : undefined,
    };
  }).filter(fits);
  const openings = select(design.openings, 100).flatMap(o => {
    const wall = design.walls.find(w => w.id === o.wallId);
    if (!wall || design.demolished.includes(wall.id)) return [];
    const at = o.offset / length(wall);
    return [{
      id: o.id, kind: o.kind, width: o.width, height: o.height, sill: o.sill,
      cx: Math.round(wall.a[0] + at * (wall.b[0] - wall.a[0])),
      cy: Math.round(wall.a[1] + at * (wall.b[1] - wall.a[1])),
    }];
  }).filter(fits);
  const materials = Object.entries(floorMaterialsOf(design));
  const floors = materials.map(([id, item]) => ({ id, name: item.name })).filter(fits);
  const products = availableFurniture(design);
  const catalog = products.map(item => ({
    id: catalogIdOf(item), name: item.name, w: item.w, d: item.d, height: furnitureHeight(item),
    mustBackToWall: BACK_REQUIRED_TYPES.has(item.type) || undefined,
  })).filter(fits);
  return {
    unit: "mm" as const, rooms, furniture, openings, floors, catalog, ceilingHeight: design.height,
    truncated: !inspect || rooms.length < design.rooms.length || furniture.length < design.furniture.length ||
      openings.length < design.openings.length || floors.length < materials.length || catalog.length < products.length,
  };
}

/** 仅用于检测手动修改，不是鉴权凭据。按稳定键顺序计算，避免刷新后 JSON 键顺序变化导致误报。 */
export function designRevision(design: Design): number {
  const data = JSON.stringify(design, (_, value) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
    : value);
  let hash = 2166136261;
  for (let i = 0; i < data.length; i++) hash = Math.imul(hash ^ data.charCodeAt(i), 16777619);
  return hash >>> 0;
}

/** 在家具的局部坐标中检测墙体，即使斜墙没参与房间划分也不能把物件嵌进去。 */
function hitsWall(item: Furniture, walls: Point[][]) {
  const angle = item.rot * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const x = item.w / 2, y = item.d / 2;
  return walls.some(poly => {
    const local = poly.map(([px, py]): Point => [
      (px - item.cx) * cos + (py - item.cy) * sin,
      (py - item.cy) * cos - (px - item.cx) * sin,
    ]);
    return clipArea(local, [-x, -y, x, y]) > 1;
  });
}

function problem(item: Furniture, layout: RoomLayout, others: Furniture[], walls: Point[][]) {
  const issue = violationsOf(item, layout)[0];
  if (issue) return problemOf(issue);
  const collision = others.find(other => {
    if (other.id === item.id) return false;
    // 普通布局允许椅子部分收进桌下，但不能把椅子中心直接放在桌面内。
    if (isTable(other) && item.type === "chair") return inRing([item.cx, item.cy], footprintCorners(other));
    if (isTable(item) && other.type === "chair") return inRing([other.cx, other.cy], footprintCorners(item));
    return overlaps(item, other);
  });
  if (collision) return "与" + collision.name + "重叠";
  if (hitsWall(item, walls)) return "与墙体重叠";
  return null;
}

const isTable = (item: Furniture) => item.type === "table" || item.type === "roundtable";

/** 餐椅围绕实际桌面沿边排布，左右或上下交替；不依赖随机数或新增家具的 ID。 */
function* seats(item: Furniture, table: Furniture, rotation?: number) {
  const { hw, hh } = aabb(table);
  const gap = Math.max(0, item.d / 2 - 60);
  const positions = (size: number) => {
    const count = Math.max(1, Math.floor(size * 2 / (item.w + 80)));
    return Array.from({ length: count }, (_, i) => (2 * i + 1 - count) * size / count);
  };
  for (const offset of positions(hw)) {
    yield { ...item, cx: table.cx + offset, cy: table.cy - hh - gap, rot: rotation ?? 0 };
    yield { ...item, cx: table.cx + offset, cy: table.cy + hh + gap, rot: rotation ?? 180 };
  }
  for (const offset of positions(hh)) {
    yield { ...item, cx: table.cx - hw - gap, cy: table.cy + offset, rot: rotation ?? 270 };
    yield { ...item, cx: table.cx + hw + gap, cy: table.cy + offset, rot: rotation ?? 90 };
  }
}

type Placement = { item: Furniture; room: Room; rot?: number; auto: boolean; added?: boolean };

function* candidates({ item, room, rot, added }: Placement, layout: RoomLayout, others: Furniture[]) {
  if (!added && inRoom([item.cx, item.cy], room)) yield item;
  if (item.type === "chair") {
    const table = [...others].reverse().find(f => isTable(f) && inRoom([f.cx, f.cy], room));
    if (table) {
      yield* seats(item, table, rot);
      return;
    }
  }
  if (BACK_REQUIRED_TYPES.has(item.type)) {
    for (const edge of layout.edges) {
      const direction = { up: 0, right: 90, down: 180, left: 270 }[edge.side];
      if (rot !== undefined && rot !== direction) continue;
      const half = item.d / 2;
      // 靠墙规则允许背面部分跨到开敞段；仍须由 violationsOf 检查实际实墙覆盖率。
      const pad = item.w * (BACK_RATIO - 0.5);
      const low = edge.from + pad, high = edge.to - pad;
      if (low > high) continue;
      const steps = Math.max(1, Math.ceil((high - low) / 50));
      for (let i = 0; i <= steps; i++) {
        const t = low + (high - low) * i / steps;
        const cx = edge.side === "left" ? edge.at + half : edge.side === "right" ? edge.at - half : t;
        const cy = edge.side === "up" ? edge.at + half : edge.side === "down" ? edge.at - half : t;
        yield { ...item, cx, cy, rot: direction };
      }
    }
    return;
  }
  const bounds = bbox(room.rings[0]);
  // 从房间中心向外搜索，限制大空间的采样数量。只调整提案里的目标，不整理用户原有家具。
  const cx = Math.round((bounds.x + bounds.x2) / 2), cy = Math.round((bounds.y + bounds.y2) / 2);
  const step = Math.max(100, Math.ceil(Math.max(bounds.x2 - bounds.x, bounds.y2 - bounds.y) / 32));
  const points: Point[] = [];
  for (let x = cx; x <= bounds.x2; x += step) {
    for (let y = cy; y <= bounds.y2; y += step) {
      points.push([x, y]);
      if (x !== cx) points.push([2 * cx - x, y]);
      if (y !== cy) points.push([x, 2 * cy - y]);
      if (x !== cx && y !== cy) points.push([2 * cx - x, 2 * cy - y]);
    }
  }
  const distance = ([x, y]: Point) => (x - cx) ** 2 + (y - cy) ** 2;
  points.sort((a, b) => distance(a) - distance(b));
  for (const [x, y] of points) {
    yield { ...item, cx: x, cy: y };
    if (rot === undefined && item.w !== item.d) yield { ...item, cx: x, cy: y, rot: (item.rot + 90) % 360 };
  }
}

function placeChanges(design: Design, changes: Placement[]) {
  if (!changes.length) return null;
  const walls = design.walls.filter(w => !design.demolished.includes(w.id)).map(w => wallPoly(w));
  const layouts = new Map<string, RoomLayout>();
  const waiting = new Set(changes.filter(c => c.auto).map(c => c.item));
  const others = design.furniture.filter(f => !waiting.has(f));
  // 先固定所有明确位置，再放置靠墙设备和餐桌，最后布置餐椅。
  const rank = (p: Placement) => !p.auto ? 0 : BACK_REQUIRED_TYPES.has(p.item.type) ? 1 : p.item.type === "chair" ? 3 : 2;
  for (const change of changes.sort((a, b) => rank(a) - rank(b))) {
    const { item, room } = change;
    const layout = layouts.get(room.id) ?? roomLayout(design, room);
    layouts.set(room.id, layout);
    if (furnitureHeight(item) > design.height) return item.name + "高度超过层高";
    if (!change.auto) {
      const failure = problem(item, layout, others, walls);
      if (failure) return item.name + failure;
      continue;
    }
    let placed = false;
    let checks = 0;
    const reasons = new Set<string>();
    const inside = others.filter(f => inRoom([f.cx, f.cy], room));
    for (const candidate of candidates(change, layout, others)) {
      const issue = problem(candidate, layout, others, walls);
      if (issue) {
        if (reasons.size < 3) reasons.add(issue);
        continue;
      }
      if (++checks > 32) break;
      if (passageBlocker([...inside, candidate], layout)) {
        reasons.add("挡住通道");
        continue;
      }
      Object.assign(item, candidate);
      others.push(item);
      placed = true;
      break;
    }
    if (!placed) {
      const reason = [...reasons].join("、") || "可用空间不足";
      return room.name + "内未找到适合" + item.name + "（" + item.w + " × " + item.d + " mm）的位置：" + reason;
    }
  }
  for (const layout of layouts.values()) {
    const blocker = passageBlocker(others.filter(f => inRoom([f.cx, f.cy], layout.room)), layout);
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
  const placements: Placement[] = [];
  const floors = floorMaterialsOf(design);
  const products = availableFurniture(design);
  let count = 0;
  for (const edit of changes) {
    if (edit.kind === "room") {
      const index = next.rooms.findIndex(room => room.id === edit.id);
      const room = next.rooms[index];
      if (!room) return reject("找不到目标房间，未更改方案。");
      if (edit.mat && !Object.prototype.hasOwnProperty.call(floors, edit.mat)) return reject("地面材料不在当前目录中。");
      const name = edit.name ?? room.name, mat = edit.mat ?? room.mat;
      if (room.name === name && room.mat === mat) continue;
      next.rooms[index] = { ...room, name, mat };
    } else if (edit.kind === "add_furniture") {
      const room = design.rooms.find(r => r.id === edit.roomId);
      const product = products.find(entry => catalogIdOf(entry) === edit.catalogId);
      if (!room || !product) return reject("找不到要添加的目录商品或目标房间。");
      const { kind, catalogId, roomId, cx, cy, rot, ...attributes } = edit;
      const item = { ...product, ...attributes, id: uid(), catalogId, cx: cx ?? 0, cy: cy ?? 0, rot: rot ?? 0 };
      if (item.type === "rug") next.furniture.unshift(item);
      else next.furniture.push(item);
      placements.push({ item, room, rot, auto: cx === undefined, added: true });
    } else {
      const index = next.furniture.findIndex(f => f.id === edit.id);
      const item = next.furniture[index];
      if (!item) return reject("找不到目标家具，未更改方案。");
      if (edit.kind === "delete_furniture") {
        if (locked(item)) return reject("不能删除楼梯或组合内的单件家具。");
        next.furniture.splice(index, 1);
      } else {
        const { kind, id, roomId, dx = 0, dy = 0, ...attributes } = edit;
        const changed = { ...item, ...attributes, cx: item.cx + dx, cy: item.cy + dy };
        const geometry = dx || dy || roomId || attributes.w || attributes.d || attributes.height || attributes.rot !== undefined;
        if (geometry) {
          if (locked(item)) return reject("组合内的家具或楼梯不能单独移动、调整尺寸或旋转。");
          const room = design.rooms.find(r => roomId ? r.id === roomId : inRoom([changed.cx, changed.cy], r));
          if (!room) return reject("找不到目标房间或家具已移出房间。");
          placements.push({ item: changed, room, rot: edit.rot, auto: !!roomId && !dx && !dy });
        }
        next.furniture[index] = changed;
      }
    }
    count++;
  }
  if (next.furniture.length > 2000) return reject("家具总数超出方案上限。");
  const failure = placeChanges(next, placements);
  if (failure) return reject(failure + "，未更改方案。");
  if (!count || designRevision(next) === revision) return reject("与当前方案一致，无需修改。");
  commit(next, design);
  return { ok: true, message: "已修改 " + count + " 个对象，可一次撤销。" };
}
