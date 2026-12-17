import { aabb, area, inRoom } from "@/lib/floor-plan/geometry";
import { overlaps, passageBlocker, roomLayout, violationsOf } from "@/lib/floor-plan/layout-rules";
import { finalizeTemplate } from "@/lib/floor-plan/templates";
import { validateDesign } from "@/lib/floor-plan/validation";
import type { Design, Furniture } from "@/lib/floor-plan/types";
import { AI_EXAMPLE_PLANS } from "./example-plans";
import { buildPlan, INNER_WALL, type Box, type FurnitureSpec, type PlanSpec } from "./floorplan-builder";

type Draft = { name: string; design: Design; summary: string; notes: string[] };
const mm = (value: number) => Math.round(value);
const metres = (value: number) => Number((value / 1000).toFixed(3));
const size = (width: number, depth: number) => metres(width) + " × " + metres(depth) + " 米";
const netArea = (d: Design) => d.rooms.reduce((sum, room) => sum + (room.counted === false ? 0 : area(room)), 0);

function decimal(input: string) {
  const digits = "零一二三四五六七八九";
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
  let result = 0, current = 0;
  const [whole, fraction] = input.replace(/两/g, "二").split("点");
  for (const c of whole) {
    if (units[c]) { result += (current || 1) * units[c]; current = 0; }
    else current = current * 10 + digits.indexOf(c);
  }
  return String(result + current) + (fraction ? "." + [...fraction].map(c => digits.indexOf(c)).join("") : "");
}

function extract(text: string) {
  // 在去掉空格前分离 m² 和卧室数，避免把「90 ㎡ 2 室」误读成「22 室」。
  const input = text.normalize("NFKC").toLowerCase()
    .replace(/mm\^?2(?![卧室房居])/g, "平方毫米").replace(/m\^?2(?![卧室房居])/g, "平方米")
    .replace(/\s+/g, "")
    .replace(/[零一二两三四五六七八九十百千]+(?:点[零一二三四五六七八九]+)?(?=毫米|米|平|[个间]?卧|室|居|房|个?样板|个?展区|[x×*乘])/g, decimal);
  const pair = input.match(/(-?\d+(?:\.\d+)?)(毫米|mm|米|m)?(?:[×x*✕]|乘以?)(-?\d+(?:\.\d+)?)(毫米|mm|米|m)?/);
  const metric = (value: string, unit?: string) => mm(Number(value) * (unit === "mm" || unit === "毫米" || (!unit && Number(value) >= 500) ? 1 : 1000));
  const length = input.match(/长(?:度|为)?[:：]?(\d+(?:\.\d+)?)(毫米|mm|米|m)(?!2)/);
  const width = input.match(/(?:面宽|开间|宽度?|宽为)[:：]?(\d+(?:\.\d+)?)(毫米|mm|米|m)(?!2)/);
  const depth = input.match(/(?:进深|纵深|深度?)[:：]?(\d+(?:\.\d+)?)(毫米|mm|米|m)(?!2)/);
  const horizontal = depth ? width ?? length : length;
  const vertical = depth ?? width;
  const dimensions = pair
    ? [metric(pair[1], pair[2] ?? pair[4]), metric(pair[3], pair[4] ?? pair[2])]
    : horizontal && vertical ? [metric(horizontal[1], horizontal[2]), metric(vertical[1], vertical[2])] : null;
  const areaMatch = input.match(/(-?\d+(?:\.\d+)?)(平方毫米|平方米|平米|平方|平|方)/);
  const target = areaMatch ? Number(areaMatch[1]) / (areaMatch[2] === "平方毫米" ? 1e6 : 1) : null;
  const count = input.match(/(\d+)(?:个|间)?(?:居室?|卧室?|室|房)/);
  const store = /门店|商铺|店面|店铺|零售店|专卖店|商店|咖啡店|展厅|收银台/.test(input);
  const studio = /工作室|办公室|办公空间/.test(input);
  const single = /单间|单室|开间公寓|大开间|单身公寓|样板间|单个房间/.test(input);
  return { dimensions, target, beds: count ? Number(count[1]) : 0, store, studio, single };
}

/** 范例按两个轴分别缩放，净空边界收口仍用原来的半墙厚，家具不等比缩成微型模型。 */
function resize(source: PlanSpec, width: number, depth: number): PlanSpec {
  const sx = width / source.width, sy = depth / source.depth;
  const half = INNER_WALL / 2;
  const box = ([x1, y1, x2, y2]: Box): Box => [
    x1 === 0 ? 0 : mm((x1 - half) * sx) + half,
    y1 === 0 ? 0 : mm((y1 - half) * sy) + half,
    x2 === source.width ? width : mm((x2 + half) * sx) - half,
    y2 === source.depth ? depth : mm((y2 + half) * sy) - half,
  ];
  return {
    ...source, width, depth,
    walls: source.walls.map(w => {
      const scale = w.dir === "h" ? sx : sy;
      return { ...w, at: mm(w.at * (w.dir === "h" ? sy : sx)), from: mm(w.from * scale), to: mm(w.to * scale) };
    }),
    openings: source.openings.map(o => {
      const horizontal = ["top", "bottom"].includes(o.wall) || source.walls.find(w => w.key === o.wall)?.dir === "h";
      const scale = horizontal ? sx : sy;
      return { ...o, at: mm(o.at * scale), width: mm(o.width * Math.min(scale, 1)) };
    }),
    rooms: source.rooms.map(r => ({ ...r, box: box(r.box!) })),
    furniture: source.furniture.map(f => ({ zone: box(f.zone), items: f.items.map(item => {
      const horizontal = item.back === "up" || item.back === "down";
      return {
        ...item, along: item.along === undefined ? undefined : mm(item.along * (horizontal ? sx : sy)),
        gap: item.gap === undefined ? undefined : mm(item.gap * (horizontal ? sy : sx)),
      };
    }) })),
  };
}

function openPlan(text: string, width: number, depth: number, store: boolean, studio: boolean, notes: string[]): PlanSpec {
  const name = store ? "门店" : studio ? "工作室" : /餐厨/.test(text) ? "餐厨样板间" : "单间";
  const door = Math.min(store ? 1400 : 900, mm(width * .55));
  const spec: PlanSpec = {
    id: "quick-plan", width, depth, walls: [],
    openings: [
      { wall: "bottom", kind: "door", at: width / 2, width: door, into: "up" },
      { wall: "top", kind: "window", at: width / 2, width: Math.min(1800, mm(width * .6)) },
    ],
    rooms: [{ id: "main", name, box: [0, 0, width, depth], mat: store ? "tile800" : "wood" }],
    furniture: [],
  };
  const items: FurnitureSpec[] = [];
  if (store) {
    const count = text.match(/([一二两三四五六\d]+)个?(?:样板)?展区/);
    const requested = count ? Number(count[1]) || Number(decimal(count[1])) : 1;
    const zones = Math.max(1, Math.min(6, Math.floor(width / 2200), requested));
    if (zones !== requested) notes.push("受面宽限制，本次仅放置 " + zones + " 个展区。");
    if (zones > 1 && depth >= 4000) {
      const edge = mm(depth * .62);
      spec.rooms = [{ id: "entry", name: "接待区", box: [0, edge, width, depth], mat: "tile800" }];
      for (let i = 0; i < zones; i++) {
        spec.rooms.push({ id: "display-" + i, name: "样板展区 " + (i + 1),
          box: [mm(width * i / zones), 0, mm(width * (i + 1) / zones), edge], mat: "tile800" });
      }
      notes.push("展区之间仅用分隔线划分，不砌实体墙。");
    } else if (zones > 1) notes.push("进深不足，本次保留一个开放展区。");
    for (let i = 0; i < zones; i++) {
      items.push({ type: "table", label: "展示台 " + (i + 1), back: "up", along: mm(width * (i + .5) / zones), gap: mm(depth * .22) });
    }
    if (/收银|接待台/.test(text)) items.push({ type: "counter", label: "收银台", back: "down", along: width * (/左侧|左边/.test(text) ? .2 : .8) });
    notes.push("展示台和收银台使用现有成品作示意，未按商业设备建模。");
    if (/仓储|仓库|库房|环形/.test(text)) notes.push("未单独分隔仓储间或规划环形通道，请在编辑器中继续调整。");
  } else if (studio) {
    items.push({ type: "desk", back: "left" }, { type: "desk", back: "right" });
    if (/洽谈|会议|资料区/.test(text)) notes.push("按开放工位起稿，洽谈室或资料区尚未独立分隔。");
  } else {
    const requested = (pattern: RegExp) => text.split(/[,，。；;、\n]/).some(part =>
      pattern.test(part) && !/(?:不要|不放|不需要|不用|不设|不摆|去掉|取消)/.test(part));
    if (requested(/玄关柜|鞋柜/)) {
      items.push({ type: "shoecab", name: text.includes("玄关柜") ? "玄关柜" : "鞋柜", back: "down", along: width / 2 + door / 2 + 800 });
    }
    if (requested(/沙发/) || (!text.includes("沙发") && requested(/起居|客厅/))) {
      items.push({ type: "sofa", name: /三人|三座/.test(text) ? "三人沙发" : "双人沙发", back: "left", along: depth * .45 });
    }
    if (requested(/双人床|单人床|卧室/)) items.push({ type: "bed", name: /单人床/.test(text) ? "单人床" : "双人床 1.5m", back: "right", along: depth * .42 });
    if (requested(/书桌|办公桌/)) items.push({ type: "desk", back: "up", along: 750 });
    if (requested(/餐桌|餐厨/)) {
      items.push({ type: "table", back: "up", gap: Math.max(0, depth / 2 - 400) });
      if (/餐厨/.test(text)) items.push({ type: "counter", back: "right" });
      if (/两种|对比|比较/.test(text)) notes.push("本次只放一款餐桌，未生成尺寸对比方案。");
    }
  }
  spec.furniture.push({ zone: [0, 0, width, depth], items });
  return spec;
}

function assemble(spec: PlanSpec) {
  return validateDesign({ ...finalizeTemplate(buildPlan(spec)), templateId: "quick-plan" });
}

/** 只移除本次起稿无法合法放置的条目；不尝试通过推移其它家具腾出空间。 */
function furnish(design: Design, notes: string[], aisle: boolean) {
  const layouts = design.rooms.map(room => roomLayout(design, room));
  const accepted: Furniture[] = [], skipped: string[] = [];
  for (const item of design.furniture) {
    const layout = layouts.find(l => inRoom([item.cx, item.cy], l.room));
    const blocks = aisle && Math.abs(item.cx - design.width / 2) < aabb(item).hw + 450;
    if (!layout || blocks || violationsOf(item, layout).length || accepted.some(f => overlaps(f, item))) {
      skipped.push(item.name);
    } else accepted.push(item);
  }
  for (const layout of layouts) {
    const inside = accepted.filter(f => inRoom([f.cx, f.cy], layout.room));
    const blocker = passageBlocker(inside, layout);
    if (blocker) notes.push(layout.room.name + "的通道可能被" + blocker.name + "阻挡，请复核。");
  }
  if (skipped.length) notes.push("受空间、门窗或家具间距限制，未放置：" + [...new Set(skipped)].join("、") + "。");
  return { ...design, furniture: accepted };
}

/** 本地规则起稿。只读文字，不访问模型、项目或账号数据。 */
export function quickPlan(text: string): Draft {
  const { dimensions, target, beds, store, studio, single } = extract(text);
  const notes: string[] = [];
  const apartment = !store && !studio && !single && beds > 0;
  const selected = Math.min(beds, 4);
  const base = apartment ? AI_EXAMPLE_PLANS[selected - 1].spec() : null;
  let width = base?.width ?? (store || studio ? 10000 : 6000);
  let depth = base?.depth ?? (store || studio ? 8000 : 5000);
  if (dimensions) {
    [width, depth] = dimensions;
  } else if (target !== null && target > 0) {
    const scale = Math.sqrt(target * 1e6 / (width * depth));
    width = mm(width * scale);
    depth = mm(depth * scale);
    notes.push("仅提供面积，长宽比例按" + (base ? "同卧室数量范例" : "矩形") + "估算。");
  } else {
    notes.push("未识别到有效长宽或面积，使用默认尺寸 " + size(width, depth) + "。");
  }
  const permitted = (w: number, d: number) => [w, d].every(v => v >= 1200 && v <= 50000);
  let design: Design;
  if (base) {
    const fits = (w: number, d: number) => permitted(w, d) && w >= base.width * .78 && d >= base.depth * .8;
    if (!fits(width, depth)) {
      notes.push("所给尺寸无法可靠套用此范例，实际采用 " + size(base.width, base.depth) + "，不是原始尺寸。");
      width = base.width;
      depth = base.depth;
    }
    design = assemble(resize(base, width, depth));
    if (!dimensions && target && target > 0) {
      for (let i = 0; i < 3; i++) {
        const factor = Math.sqrt(target / netArea(design));
        const w = mm(design.width * factor), d = mm(design.depth * factor);
        if (!fits(w, d) || Math.abs(target - netArea(design)) < .05) break;
        design = assemble(resize(base, w, d));
      }
    }
    if (selected !== beds) notes.push("最多支持 4 间卧室，未按 " + beds + " 间卧室生成。");
    notes.push("住宅使用本地范例，实际为 " + selected + " 卧、1 卫，客餐区未独立分厅。套房、朝向、适老和特殊家具需求未自动落实。");
  } else {
    if (!permitted(width, depth)) {
      width = store || studio ? 10000 : 6000;
      depth = store || studio ? 8000 : 5000;
      notes.push("尺寸超出本地起稿范围（每边 1.2–50 米），实际按 " + size(width, depth) + " 起稿。");
    }
    design = assemble(openPlan(text, width, depth, store, studio, notes));
    if (!store && !studio && !single && !dimensions && !target) notes.push("未识别户型，先以开放单间示意。");
  }
  const aisle = !base && !store && !studio && /中间通道|中央通道|中间过道/.test(text);
  design = furnish(design, notes, aisle);
  const actual = netArea(design);
  if (target !== null && Math.abs(actual - target) > .1) notes.push("目标 " + target + " ㎡，实际净面积 " + actual.toFixed(1) + " ㎡，请核对尺寸与墙体占地。");
  const name = base ? selected + " 卧住宅" : store ? "门店" : studio ? "工作室" : design.rooms[0].name;
  const summary = name + (base ? "范例" : "示意") + "，" + size(design.width, design.depth) + "，净面积 " + actual.toFixed(1) + " ㎡，"
    + design.rooms.length + " 个空间、" + design.furniture.length + " 件家具。" + (aisle ? "中间留出 0.9 米通道。" : "");
  notes.push("本地规则只解析文字，门窗和摆位为示意；未识别附件或校核实际建筑条件。");
  return { name, design, summary, notes };
}
