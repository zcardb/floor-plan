import polygonClipping from "polygon-clipping";
import { materials } from "@/lib/floor-plan/catalog";
import { area, bbox, inRoom, rect, ringArea } from "@/lib/floor-plan/geometry";
import { overlaps, passageBlocker, problemOf, roomLayout, violationsOf } from "@/lib/floor-plan/layout-rules";
import type { Design, Point } from "@/lib/floor-plan/types";
import type { AiCatalog } from "../types";
import { INNER_WALL } from "./floorplan-builder";
import { sanitizePlan } from "./sanitize";

type Line = { dir: "h" | "v"; at: number; from: number; to: number };

function check(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error("户型草稿无效：" + reason);
}
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const key = (value: unknown): value is string =>
  typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= 40;
const within = (n: unknown, min: number, max: number): n is number =>
  typeof n === "number" && Number.isFinite(n) && min <= n && n <= max;

function lines(ring: Point[]): Line[] {
  return ring.map(([x, y], i) => {
    const [x2, y2] = ring[(i + 1) % ring.length];
    check(x === x2 || y === y2, "轮廓包含非正交边");
    return y === y2
      ? { dir: "h", at: y, from: Math.min(x, x2), to: Math.max(x, x2) }
      : { dir: "v", at: x, from: Math.min(y, y2), to: Math.max(y, y2) };
  });
}

const overlap = (a: Line, b: Line) => a.dir === b.dir && a.at === b.at
  ? Math.min(a.to, b.to) - Math.max(a.from, b.from) : -1;
const cross = (a: Line, b: Line) => a.dir !== b.dir && within(a.at, b.from, b.to) && within(b.at, a.from, a.to);

function checkedRing(value: unknown, width: number, depth: number, outer = false) {
  check(Array.isArray(value) && value.length >= 4 && value.length <= 40 && value.every(p =>
    Array.isArray(p) && p.length === 2 && within(p[0], 0, width) && within(p[1], 0, depth)), "轮廓为空、越界或顶点数不在 4–40 之间");
  const ring = value as Point[];
  const edges = lines(ring);
  edges.forEach((line, i) => {
    check(line.to - line.from >= (outer ? 600 : 10), "轮廓边过短");
    for (let j = 0; j < i; j++) {
      const adjacent = j === i - 1 || (j === 0 && i === edges.length - 1);
      check(adjacent ? overlap(line, edges[j]) <= 0 : !cross(line, edges[j]) && overlap(line, edges[j]) < 0, "轮廓存在自交或折返");
    }
  });
  check(ringArea(ring) >= 1_500_000, "房间面积不足 1.5 ㎡");
  return ring;
}

/** 开放式分区可能没有实体墙。共边上须连续留出至少 600mm 才能作为通路。 */
function connected(a: Line[], b: Line[], walls: Line[]) {
  return a.some(line => b.some(other => {
    if (overlap(line, other) < 600) return false;
    let from = Math.max(line.from, other.from);
    const to = Math.min(line.to, other.to);
    const cuts = walls.filter(w => overlap(w, line) > 0).sort((p, q) => p.from - q.from);
    for (const cut of cuts) {
      if (Math.min(cut.from, to) - from >= 600) return true;
      from = Math.max(from, cut.to);
    }
    return to - from >= 600;
  }));
}

/** WS 返回的是模型原始输出，不能像旧版容错导入那样静默缩放、删掉门窗或改成矩形。 */
export function checkDraft(raw: unknown, catalog: AiCatalog) {
  check(record(raw), "需要 JSON 对象");
  const { width, depth, rooms, openings, furniture } = raw;
  check(within(width, 3000, 40000) && within(depth, 3000, 40000), "长宽应为 3000–40000 毫米");
  const outline = raw.outline === undefined ? rect(0, 0, width, depth) : checkedRing(raw.outline, width, depth, true);
  const bounds = bbox(outline);
  check(!bounds.x && !bounds.y && bounds.x2 === width && bounds.y2 === depth, "外轮廓与长宽不一致");
  const boundary = lines(outline);
  const outside = boundary.map((_, i) => raw.outline === undefined ? ["top", "right", "bottom", "left"][i] : "e" + (i + 1));
  const spans = new Map(outside.map((name, i) => [name, boundary[i]]));
  const walls: Line[] = [];
  check(Array.isArray(raw.walls) && raw.walls.length <= 80, "内墙应为数组且不超过 80 面");
  for (const wall of raw.walls) {
    check(record(wall) && key(wall.key) && !spans.has(wall.key), "内墙标识缺失或重复");
    const { dir, at, from, to } = wall;
    check(dir === "h" || dir === "v", "内墙方向无效");
    const limit = dir === "h" ? width : depth;
    check(within(at, 300, (dir === "h" ? depth : width) - 300) && within(from, 0, limit) && within(to, from + 600, limit), "内墙越界或短于 600 毫米");
    const line = { dir, at, from, to } as Line;
    check([...spans.values()].every(other => overlap(line, other) <= 0), "墙体重叠");
    spans.set(wall.key, line);
    walls.push(line);
  }
  for (const wall of walls) {
    for (const end of [wall.from, wall.to]) {
      check([...spans.values()].some(line => line !== wall &&
        (cross(wall, line) && line.at === end || overlap(wall, line) === 0 && (line.from === end || line.to === end))), "内墙端点没有连接其它墙体");
    }
  }

  check(Array.isArray(rooms) && rooms.length > 0 && rooms.length <= 40, "空间数量应为 1–40");
  const zones = new Map<string, Line[]>();
  const rings: Point[][] = [];
  for (const room of rooms) {
    check(record(room) && key(room.id) && !zones.has(room.id), "房间标识缺失或重复");
    check(key(room.name) && room.name.length <= 20, "房间名称为空或过长");
    check(room.mat === undefined || key(room.mat) && Object.prototype.hasOwnProperty.call(materials, room.mat), "地材不在目录中");
    let polygon = room.poly;
    if (room.box !== undefined) {
      check(Array.isArray(room.box) && room.box.length === 4, "矩形房间缺少坐标");
      const [x, y, x2, y2] = room.box;
      check(within(x, 0, width) && within(y, 0, depth) && within(x2, x, width) && within(y2, y, depth), "房间坐标越界或顺序错误");
      polygon = rect(x, y, x2 - x, y2 - y);
    }
    const ring = checkedRing(polygon, width, depth);
    check(!polygonClipping.difference([ring], [outline]).length, "房间超出外轮廓");
    check(rings.every(other => !polygonClipping.intersection([ring], [other]).length), "房间相互重叠");
    rings.push(ring);
    zones.set(room.id, lines(ring));
  }
  check(rings.reduce((sum, ring) => sum + ringArea(ring), 0) >= ringArea(outline) * .9, "房间与外轮廓之间存在大面积空白");
  for (const line of walls) {
    check([...zones.values()].some(edges => edges.some(edge => overlap(line, edge) > 0)), "内墙与空间分区不一致");
  }

  const reachable = new Set<string>();
  const links: string[][] = [];
  const batches = new Map<string, Line[]>();
  check(Array.isArray(openings) && openings.length <= 100, "门窗须为数组且不超过 100 个");
  for (const opening of openings) {
    check(record(opening) && key(opening.wall), "门窗缺少墙体引用");
    const line = spans.get(opening.wall);
    check(line, "门窗引用了不存在的墙体");
    const { kind, at, width, into, hinge } = opening;
    check(kind === "door" || kind === "window", "开口必须为门或窗");
    const outer = outside.includes(opening.wall);
    check(kind !== "window" || outer, "窗只能布置在外墙上");
    check(within(width, 600, kind === "door" ? 2400 : 3600), "门窗宽度不在支持范围内");
    check(within(at, line.from + width / 2 + 100, line.to - width / 2 - 100), "门窗越界或距墙端不足 100 毫米");
    check(hinge === undefined || hinge === "start" || hinge === "end", "门铰链方向无效");
    if (into !== undefined) check(line.dir === "h" ? into === "up" || into === "down" : into === "left" || into === "right", "门的开向与墙体不符");
    const cut = { ...line, from: at - width / 2, to: at + width / 2 };
    const used = batches.get(opening.wall) ?? [];
    check(!used.some(part => overlap(part, cut) > -100), "同墙门窗重叠或间距不足 100 毫米");
    check(!walls.some(w => cross(line, w) && Math.abs(at - w.at) < width / 2 + INNER_WALL / 2), "门窗与垂直墙体相交");
    used.push(cut);
    batches.set(opening.wall, used);
    const linked = [...zones].filter(([, edges]) => edges.some(e => overlap(e, cut) >= width - 1)).map(([id]) => id);
    check(linked.length === (outer ? 1 : 2), "门窗与相邻房间的边界不匹配");
    if (kind === "door") {
      if (outer) reachable.add(linked[0]);
      else links.push(linked);
    }
  }
  check(reachable.size, "缺少外墙入户门");
  for (const [id, edges] of zones) {
    for (const [other, neighbor] of zones) {
      if (id < other && connected(edges, neighbor, walls)) links.push([id, other]);
    }
  }
  for (let pass = 0; pass < zones.size; pass++) {
    for (const [a, b] of links) {
      if (reachable.has(a)) reachable.add(b);
      if (reachable.has(b)) reachable.add(a);
    }
  }
  check(reachable.size === zones.size, "有房间无法从入户门到达");

  check(Array.isArray(furniture) && furniture.length <= 100, "家具分组无效");
  let count = 0;
  const perRoom = new Map<string, number>();
  for (const group of furniture) {
    check(record(group) && key(group.room) && zones.has(group.room) && Array.isArray(group.items), "家具引用了不存在的房间");
    const total = (perRoom.get(group.room) ?? 0) + group.items.length;
    perRoom.set(group.room, total);
    count += group.items.length;
    check(count <= 100 && total <= 40, "家具超出整户 100 件或单间 40 件的上限");
    for (const item of group.items) {
      check(record(item) && key(item.code) && catalog.byCode.has(item.code), "家具代号不在本次目录中");
      check(item.back === "up" || item.back === "down" || item.back === "left" || item.back === "right", "家具朝向无效");
      check((item.along === undefined || within(item.along, 0, 40000)) && (item.gap === undefined || within(item.gap, 0, 40000)), "家具位置无效");
    }
  }
  const spec = sanitizePlan(raw, { catalog });
  check(spec.rooms.length === rooms.length && spec.walls.length === walls.length &&
    spec.openings.length === openings.length && !!spec.outline === !!raw.outline &&
    spec.furniture.reduce((sum, zone) => sum + zone.items.length, 0) === count, "存在无法按原样生成的构件");
  return spec;
}

export function checkBuiltDraft(design: Design, rooms: number, openings: number) {
  check(design.rooms.length === rooms && design.openings.length === openings, "生成后的空间或开口数量不符");
  for (const room of design.rooms) check(area(room) >= 1.5, "房间净面积过小");
  for (const item of design.furniture) {
    check(design.rooms.some(r => inRoom([item.cx, item.cy], r)), "家具位于房间之外");
    check(!design.furniture.some(other => other !== item && overlaps(item, other)), item.name + "与其它家具重叠");
  }
  for (const room of design.rooms) {
    const layout = roomLayout(design, room);
    const placed = design.furniture.filter(item => inRoom([item.cx, item.cy], room));
    for (const item of placed) {
      const conflict = violationsOf(item, layout).find(issue => issue.kind !== "backing");
      if (conflict) check(false, item.name + problemOf(conflict));
    }
    check(!passageBlocker(placed, layout), room.name + "通道被家具阻挡");
  }
}
