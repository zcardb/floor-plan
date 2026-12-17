import type { AccountLibraryData } from "@/features/account-library";
import { libraryWithOverrides } from "@/lib/floor-plan/builtin-assets";
import { catalogIdOf } from "@/lib/floor-plan/catalog";
import { costBreakdown, type CostPart } from "@/lib/floor-plan/cost-breakdown";
import { effectiveCostDesign, priceSource, type AccountCostSettings } from "@/lib/floor-plan/cost-defaults";
import { furnitureKey, openingDimensions, openingRoomIds, priceOf, validPrice, type PriceGroup } from "@/lib/floor-plan/costs";
import { DECOR_STYLES, designStyle, METAL_LABEL, type DecorStyle } from "@/lib/floor-plan/decor-styles";
import { DOOR_TYPE_LABEL, doorType } from "@/lib/floor-plan/door-type";
import { floorPatterns, pickableFloors } from "@/lib/floor-plan/floor-materials";
import { area, inRoom } from "@/lib/floor-plan/geometry";
import {
  defaultOpeningSize, openingKinds, openingName, openingPriceKey, pickableOpenings,
  pickableSurfaces, standardOpeningName, surfaceCategory,
} from "@/lib/floor-plan/hard-materials";
import { projectProcurement } from "@/lib/floor-plan/material-procurement";
import { isStairs, stairRiser } from "@/lib/floor-plan/stairs";
import type { Design, Furniture, LibraryItem } from "@/lib/floor-plan/types";
import type { KnowledgeHit } from "../types";

export type CatalogContext = {
  design: Design;
  library?: AccountLibraryData;
  defaults?: AccountCostSettings;
  /** 管理端检索测试：不引入当前项目的实例、预算、价格覆盖和风格快照。 */
  catalogOnly?: boolean;
};

// 外部名称是检索标签而非可执行指令。原始标识只在本地做关联，不把 URL、联系方式或凭据拼进摘要。
const privateText = /(?:https?:|data:|blob:|file:|\/\/|www\.|@|[\\/]|[<>]|(?:token|secret|api[_ -]?key|password)\s*[:=]|[a-z\d_-]{28,}|(?:\d[ -]?){11})/i;
function label(raw: string | undefined, fallback: string) {
  const value = raw?.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim();
  return value && !privateText.test(value) ? value.slice(0, 80) : fallback;
}

function documentId(prefix: string, key: string) {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  return prefix + "-" + (hash >>> 0).toString(36);
}

const n = (value: number) => Number(value.toFixed(2));
const color = (value: string) => /^#[0-9a-f]{6}$/i.test(value) ? value : "未指定";
const formatPrice = (price: number | null, unit: string) =>
  validPrice(price) ? n(price) + " 元/" + unit : "未定价（元/" + unit + "）";

function specs(item: Furniture | LibraryItem) {
  const height = item.height ?? (item.stair ? item.stair.steps * stairRiser(item.stair) : undefined);
  return "宽 " + n(item.w) + " × 深 " + n(item.d) + (height ? " × 高 " + n(height) : "") + " mm，颜色 " + color(item.color);
}

/** 每次从调用方的当前项目、账号目录与价格设置生成，不保留跨账号缓存。 */
export function catalogDocuments({ design: plan, library, defaults = {}, catalogOnly = false }: CatalogContext): KnowledgeHit[] {
  const design: Design = catalogOnly ? {
    version: 2, template: "blank", width: plan.width, depth: plan.depth, height: plan.height, thickness: plan.thickness,
    rooms: [], walls: [], openings: [], furniture: [], demolished: [],
  } : plan;
  const docs: KnowledgeHit[] = [];
  const add = (source: KnowledgeHit["source"], id: string, title: string, details: string[], keywords: string[]) => {
    const text = details.filter(Boolean).join("；");
    docs.push({ source, id, title, snippet: text.length <= 450 ? text : text.slice(0, 449) + "…", keywords });
  };
  const current = effectiveCostDesign(design, defaults);
  // 账号独有条目只补入目录查价视图，不能影响实际清单或已放置实例。
  const catalog: Design = {
    ...current,
    customCatalog: [...(design.customCatalog ?? []), ...(library?.furniture ?? [])],
    customFloors: [...(design.customFloors ?? []), ...(library?.floors ?? [])],
    customWalls: [...(design.customWalls ?? []), ...(library?.walls ?? [])],
    customOpenings: [...(design.customOpenings ?? []), ...(library?.openings ?? [])],
    customRoofs: [...(design.customRoofs ?? []), ...(library?.roofs ?? [])],
    customCeilings: [...(design.customCeilings ?? []), ...(library?.ceilings ?? [])],
  };
  const pricing = (group: PriceGroup, key: string, origin: string, data = catalog) => {
    const price = priceOf(data, group, key);
    const unit = group === "furniturePrices" ? "件" : group === "floorPrices" ? current.costSettings?.procurement?.[key]?.unit ?? "m²" : "m²";
    const source = priceSource(design, defaults, group, key);
    const from = source === "内置参考" && !origin.startsWith("内置") ? origin : source;
    return "单价：" + formatPrice(price, unit) + "，来源：" + from;
  };
  const costs = costBreakdown(current);
  const rooms = new Map(design.rooms.map(room => [room.id, label(room.name, "未命名房间")]));
  const usage = new Map<string, Set<string>>();
  const recordUsage = (parts: CostPart[], owner: string) => {
    for (const part of parts) {
      const id = part.group + ":" + part.key;
      if (!usage.has(id)) usage.set(id, new Set());
      usage.get(id)!.add(owner);
    }
  };
  const usedIn = (group: PriceGroup, key: string) => {
    if (catalogOnly) return "";
    const owners = usage.get(group + ":" + key);
    return owners ? "当前方案使用位置：" + [...owners].join("、") : "当前方案未使用";
  };
  const total = (value: number, missing: number, priced: boolean) =>
    missing && !priced ? missing + " 项未定价，暂无合计"
      : (missing ? "已计价合计 " : "合计 ") + n(value) + " 元" + (missing ? "，另有 " + missing + " 项未定价，未计入合计" : "");
  const hasPrice = (p: CostPart) => p.price !== null;
  const amount = (value: number, parts: CostPart[]) =>
    parts.length && !parts.some(hasPrice) ? "未定价" : value + " 元";
  const detail = (part: CostPart) => {
    const title = part.group === "labor" ? "人工费" : label(part.label, "项目条目");
    return title + " " + (part.price === null ? "未定价" : n(part.subtotal) + " 元");
  };
  if (!catalogOnly) {
    const hard = [...costs.rooms.flatMap(room => room.hard), ...costs.shared.filter(p => p.group !== "furniturePrices")];
    const soft = [...costs.rooms.flatMap(room => room.soft), ...costs.shared.filter(p => p.group === "furniturePrices")];
    add("budget", "budget-total", "当前方案 · 全屋造价", [
      total(costs.total, costs.unpriced, costs.pricedCount > 0 || costs.shared.some(hasPrice)),
      "硬装含人工 " + amount(costs.hardTotal, hard) + "，软装 " + amount(costs.softTotal, soft),
      "其中公共项 " + amount(costs.sharedTotal, costs.shared) + "（不重复相加）",
      "同款合并后已定价 " + costs.pricedCount + "/" + costs.priceableCount + " 项",
    ], ["全屋", "总价", "预算", "成本", "造价", "报价", "未定价"]);
  }
  for (const [index, room] of costs.rooms.entries()) {
    const name = rooms.get(room.roomId)!;
    const parts = [...room.hard, ...room.soft];
    recordUsage(parts, name);
    add("budget", documentId("room", room.roomId), "当前方案 · " + name + "成本", [
      total(room.total, room.unpriced, parts.some(hasPrice)), "面积 " + n(area(design.rooms[index])) + " m²",
      "硬装 " + amount(room.hardTotal, room.hard) + "，软装 " + amount(room.softTotal, room.soft), "不含公共项，地面按面积分摊，共用门窗按邻间分摊",
      ...parts.map(detail),
    ], [name, "房间", "造价", "预算", "明细"]);
  }
  if (costs.shared.length) {
    recordUsage(costs.shared, "全屋公共项");
    add("budget", "budget-shared", "当前方案 · 全屋公共项", [
      total(costs.sharedTotal, costs.shared.filter(part => part.price === null).length, costs.shared.some(hasPrice)), ...costs.shared.map(detail),
    ], ["公共项", "人工", "施工", "拆改"]);
  }

  const seen = new Set<string>();
  const overrides = new Set(library?.overrides?.map(catalogIdOf));
  const furniture = (items: LibraryItem[], source: string) => {
    for (const item of items) {
      const key = catalogIdOf(item);
      if (seen.has(key)) continue;
      seen.add(key);
      const origin = source === "内置家具库" && overrides.has(key) ? "内置家具库（账号覆盖）" : source;
      const name = label(item.name, "家具"), category = isStairs(item) ? "楼梯" : label(item.category, "家具");
      add("furniture", documentId("product", key), "家具目录 · " + name, [
        origin + "，" + category, specs(item), pricing("furniturePrices", key, origin),
        usedIn("furniturePrices", key), isStairs(item) ? "楼梯按硬装计费" : "",
      ], [name, category, origin, "规格", "单价", "尺寸"]);
    }
  };
  furniture(design.customCatalog ?? [], "项目家具库");
  furniture(library?.furniture ?? [], "账号家具库");
  furniture(libraryWithOverrides(library?.overrides ?? []), "内置家具库");
  for (const item of design.furniture) {
    const key = furnitureKey(item), name = label(item.name, "家具");
    const room = design.rooms.find(r => inRoom([item.cx, item.cy], r));
    const owner = room ? rooms.get(room.id)! : "房间外";
    add("furniture", documentId("placed", item.id), "当前方案 · " + owner + " · " + name, [
      "已摆放 1 件", specs(item), "旋转 " + n(item.rot) + "°", pricing("furniturePrices", key, "项目家具库", current),
      item.groupId ? "已组合" : "", isStairs(item) ? "楼梯按硬装计费" : "",
    ], [name, owner, "当前方案", "已摆放", "尺寸", "单价"]);
  }

  for (const { key, material, fromAccount } of pickableFloors(design, library?.floors ?? [])) {
    const origin = fromAccount ? "账号地面库" : material.custom ? "项目地面库" : "内置地面库";
    const name = label(material.name, "地材");
    const spec = current.costSettings?.procurement?.[key];
    const purchase = projectProcurement(current, key);
    const pattern = floorPatterns.find(p => p.value === material.pattern)?.label ?? "";
    add("material", documentId("floor", key), "地面目录 · " + name, [
      origin + "，" + pattern + "，颜色 " + color(material.color),
      material.length && material.width ? "材料规格 " + material.length + " × " + material.width + " mm" : "",
      pricing("floorPrices", key, origin), "采购损耗率 " + (spec?.waste ?? 5) + "%",
      spec?.length && spec.width ? "采购规格 " + spec.length + " × " + spec.width + " mm" : "",
      spec?.perBox ? "每箱 " + spec.perBox + " 张" : "",
      purchase.netArea ? "全屋净面积 " + n(purchase.netArea) + " m²，采购 " + n(purchase.quantity) + " " + purchase.unit : "",
      usedIn("floorPrices", key),
    ], [name, "地材", "地面", "采购", "单价", pattern]);
  }
  const surfaces = [
    ["wall", "wallPrices", library?.walls, design.customWalls],
    ["roof", "roofPrices", library?.roofs, design.customRoofs],
    ["ceiling", "ceilingPrices", library?.ceilings, design.customCeilings],
  ] as const;
  for (const [kind, group, account, project] of surfaces) {
    const category = surfaceCategory(kind);
    for (const option of pickableSurfaces(design, kind, account ?? [])) {
      const origin = (option.fromAccount ? "账号" : project?.some(p => p.key === option.key) ? "项目" : "内置") + category + "库";
      const name = label(option.name, category);
      add("material", documentId(kind, option.key), category + "目录 · " + name, [
        origin + "，颜色 " + color(option.material.color), pricing(group, option.key, origin), usedIn(group, option.key),
        kind === "wall" ? "计价面积扣除门窗" : kind === "roof" ? "按屋面坡度换算斜面积" : "按房间面积计价",
      ], [name, category, "硬装", "单价"]);
    }
  }
  for (const { value: kind, label: category } of openingKinds) {
    const variants = [
      { key: kind, item: { name: standardOpeningName(kind), ...defaultOpeningSize(kind) }, fromAccount: false },
      ...pickableOpenings(design, library?.openings ?? [], kind),
    ];
    for (const { key, item, fromAccount } of variants) {
      const origin = (fromAccount ? "账号" : key === kind ? "内置" : "项目") + "门窗库";
      const name = label(item.name, category);
      add("material", documentId("variant", key), "门窗目录 · " + name, [
        origin + "，" + category, "目录宽 " + item.width + " × 高 " + item.height + " mm",
        pricing("openingPrices", key, origin), usedIn("openingPrices", key),
      ], [name, category, "门窗", "尺寸", "款式", "单价"]);
    }
  }
  for (const opening of design.openings) {
    if (design.demolished.includes(opening.wallId)) continue;
    const name = label(openingName(design, opening), "开口");
    const { sill, height, area } = openingDimensions(opening, design);
    const owners = openingRoomIds(design, opening).map(id => rooms.get(id)!);
    add("material", documentId("opening", opening.id), "当前方案 · " + name, [
      "实际宽 " + opening.width + " × 高 " + height + " mm，面积 " + n(area) + " m²",
      opening.kind === "door" ? DOOR_TYPE_LABEL[doorType(opening)] : opening.kind === "window" ? "窗台高 " + sill + " mm" : "无门扇",
      pricing("openingPrices", openingPriceKey(opening), "项目门窗库", current),
      owners.length ? "相邻房间：" + owners.join("、") : "全屋公共项",
    ], [name, "门窗", "当前方案", "尺寸", ...owners]);
  }

  const active = designStyle(design);
  const styleDoc = (item: DecorStyle, origin: string, selected: boolean) => {
    const name = label(item.name, "自定义风格"), category = label(item.category, "默认");
    add("style", documentId("style", origin + ":" + item.id), origin + " · " + name, [
      selected ? "当前方案正在使用" : "可选风格", category, origin === "内置风格" ? item.summary : "",
      "墙面 " + color(item.wall) + "，门扇 " + color(item.door) + "，木作 " + color(item.wood) + "，点缀 " + color(item.accent),
      "五金 " + METAL_LABEL[item.metal], item.keep ? "保留家具本色" : "按家具角色配色",
      "仅影响 3D 渲染，不调整家具清单、地材或造价",
    ], [name, category, "装修风格", "配色", "3D", ...(selected ? ["当前方案"] : [])]);
  };
  for (const style of DECOR_STYLES) styleDoc(style, "内置风格", !catalogOnly && active.id === style.id);
  for (const style of library?.styles ?? []) styleDoc(style, "账号风格", false);
  if (active === design.customStyle) styleDoc(active, "项目风格快照", true);
  return docs;
}
