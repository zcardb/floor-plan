import { describe, expect, it } from "vitest";
import { catalogIdOf, library } from "@/lib/floor-plan/catalog";
import { DECOR_STYLES } from "@/lib/floor-plan/decor-styles";
import { blankDesign } from "@/lib/floor-plan/templates";
import type { LibraryItem } from "@/lib/floor-plan/types";
import { catalogDocuments, type CatalogContext } from "../model/catalog";
import type { KnowledgeHit } from "../types";

const chair = library.find(item => item.name === "餐椅")!;
const chairId = catalogIdOf(chair);
const placed = { ...chair, id: "seat-1", cx: 1500, cy: 1200, rot: 0 };
const account = (): CatalogContext["library"] => ({
  furniture: [], overrides: [], floors: [], walls: [], roofs: [], ceilings: [], openings: [], styles: [],
});
const get = (hits: KnowledgeHit[], title: string) => {
  const found = hits.filter(doc => doc.title === title);
  expect(found, title).toHaveLength(1);
  return found[0];
};

describe("实时目录与当前方案", () => {
  it("项目与账号同款只收录项目版本，未选用的账号款式可查价但不计入清单", () => {
    const design = blankDesign(), mine = account();
    const product = { ...chair, catalogId: "custom-1", name: "胡桃餐椅", price: 400 };
    design.customCatalog = [product];
    design.furniture = [{ ...placed, ...product }];
    mine.furniture = [
      { ...product, price: 800, name: "账号新版餐椅" },
      { ...product, catalogId: "custom-2", price: 2000, name: "未放置餐椅" },
    ];
    const docs = catalogDocuments({ design, library: mine });
    const entry = get(docs, "家具目录 · 胡桃餐椅");
    expect(entry.snippet).toContain("400 元/件");
    expect(entry.snippet).toContain("项目家具库");
    expect(entry.snippet).toContain("当前方案使用位置：房间 1");
    expect(docs.some(doc => doc.title.includes("账号新版餐椅"))).toBe(false);
    expect(get(docs, "家具目录 · 未放置餐椅").snippet).toMatch(/账号家具库.*2000 元\/件.*当前方案未使用/);
    expect(get(docs, "当前方案 · 全屋造价").snippet).toContain("软装 400 元");
  });

  it("内置覆写用于目录，新放置尺寸和方案内实际名称尺寸分开，改价和切换账号后无残留", () => {
    const design = blankDesign(), mine = account();
    mine.overrides = [{ ...chair, name: "我家餐椅", w: 560, d: 515 }];
    design.furniture = [{ ...placed, name: "定制矮椅", w: 405, height: 750 }];
    const docs = catalogDocuments({ design, library: mine, defaults: { furniturePrices: { [chairId]: 129.8 } } });
    expect(get(docs, "家具目录 · 我家餐椅").snippet).toMatch(/账号覆盖.*宽 560 × 深 515.*129.8 元\/件.*账号默认/);
    const instance = get(docs, "当前方案 · 房间 1 · 定制矮椅");
    expect(instance.snippet).toMatch(/宽 405 × 深 480 × 高 750 mm.*129.8 元\/件/);
    const next = catalogDocuments({ design });
    expect(next.some(doc => doc.title.includes("我家餐椅"))).toBe(false);
    const fresh = get(next, instance.title);
    expect(fresh.id).toBe(instance.id);
    expect(fresh.snippet).toContain("未定价");
    expect(fresh.snippet).not.toContain("129.8");
  });

  it("显式 null 覆盖账号默认价，未定价不能写成免费；真实零价仍可区分", () => {
    const design = blankDesign(), defaults = { furniturePrices: { [chairId]: 168 } };
    design.furniture = [placed];
    design.costSettings = { furniturePrices: { [chairId]: null } };
    const docs = catalogDocuments({ design, defaults });
    const text = get(docs, "家具目录 · 餐椅").snippet;
    expect(text).toMatch(/未定价.*元\/件.*项目覆盖/);
    expect(text).not.toMatch(/0 元\/件|168/);
    expect(get(docs, "当前方案 · 房间 1成本").snippet).toContain("餐椅 未定价");
    expect(get(docs, "当前方案 · 全屋造价").snippet).toContain("软装 未定价");
    design.costSettings.furniturePrices![chairId] = 0;
    const current = get(catalogDocuments({ design, defaults }), "家具目录 · 餐椅").snippet;
    expect(current).toContain("0 元/件");
    expect(current).not.toContain("未定价");
  });

  it("仅查目录不产生虚构房间或预算，也不带入项目内名称、单价和当前装修风格", () => {
    const design = blankDesign();
    design.furniture = [{ ...placed, name: "仅项目可见" }];
    design.costSettings = { furniturePrices: { [chairId]: 888 } };
    design.customCatalog = [{ ...chair, name: "项目专用", catalogId: "project-chair" }];
    const docs = catalogDocuments({ design, catalogOnly: true, defaults: { furniturePrices: { [chairId]: 100 } } });
    expect(docs.some(doc => doc.source === "budget")).toBe(false);
    expect(JSON.stringify(docs)).not.toMatch(/仅项目可见|项目专用|当前方案|888 元|房间 1/);
    expect(get(docs, "家具目录 · 餐椅").snippet).toContain("100 元/件");
  });

  it("复用采购算量，按箱计价与旧版单独按平方米覆盖不能混用", () => {
    const design = blankDesign();
    design.rooms[0].mat = "tile800";
    const defaults = {
      floorPrices: { tile800: 30.5 },
      procurement: { tile800: { unit: "箱" as const, waste: 5, length: 800, width: 800, perBox: 4 } },
    };
    const docs = catalogDocuments({ design, defaults });
    expect(get(docs, "地面目录 · 800 地砖").snippet).toMatch(/30.5 元\/箱.*采购损耗率 5%.*每箱 4 张.*净面积 36 m²，采购 15 箱/);
    expect(get(docs, "当前方案 · 全屋造价").snippet).toContain("457.5 元");
    design.costSettings = { floorPrices: { tile800: 100 } };
    const legacy = catalogDocuments({ design, defaults });
    const floor = get(legacy, "地面目录 · 800 地砖").snippet;
    expect(floor).toMatch(/100 元\/m².*项目覆盖.*37.8 m²/);
    expect(floor).not.toContain("箱");
    expect(get(legacy, "当前方案 · 全屋造价").snippet).toContain("3780 元");
  });

  it("覆盖墙地顶与开口目录，开口的实际宽度与目录宽度分别记录，拆除墙上的开口不参与", () => {
    const design = blankDesign(), mine = account();
    mine.walls.push({ key: "wall-silk", name: "绢丝墙布", color: "#bbaaaa", price: 48 });
    mine.floors.push({ key: "floor-1", name: "定制地毯", color: "#aaaaff", pattern: "seamless", price: 100 });
    design.customOpenings = [{ key: "win-x", kind: "window", name: "大落地窗", width: 1800, height: 2000, price: 560 }];
    design.openings = [
      { id: "active", kind: "window", variant: "win-x", width: 1400, height: 2000, sill: 500, offset: 2000, wallId: "outer-0" },
      { id: "lost", kind: "passage", width: 1500, offset: 2000, wallId: "outer-1" },
    ];
    design.demolished.push("outer-1");
    design.rooms[0].roofMat = "glazedTile";
    design.rooms[0].ceilingMat = "gypsum";
    const docs = catalogDocuments({ design, library: mine });
    expect(get(docs, "地面目录 · 定制地毯").snippet).toContain("100 元/m²");
    expect(get(docs, "墙面目录 · 绢丝墙布").snippet).toContain("48 元/m²");
    expect(get(docs, "屋面目录 · 琉璃瓦").snippet).toContain("房间 1");
    expect(get(docs, "吊顶目录 · 石膏板吊顶").snippet).toContain("房间 1");
    expect(get(docs, "门窗目录 · 大落地窗").snippet).toContain("目录宽 1800 × 高 2000");
    expect(get(docs, "当前方案 · 大落地窗").snippet).toMatch(/实际宽 1400 × 高 2000.*面积 2.8 m².*窗台高 500.*560 元\/m²/);
    expect(docs.some(doc => doc.title === "当前方案 · 垭口")).toBe(false);
  });

  it("项目自定义风格与同 id 的账号新版本分开，未知风格按实际渲染回落", () => {
    const design = blankDesign(), mine = account();
    const own = { ...DECOR_STYLES[1], id: "my-abcdef1234", name: "我的奶油风", wall: "#e0d0c0" };
    design.styleId = own.id;
    design.customStyle = own;
    mine.styles = [{ ...own, wall: "#002244" }];
    const docs = catalogDocuments({ design, library: mine });
    expect(get(docs, "项目风格快照 · 我的奶油风").snippet).toMatch(/当前方案正在使用.*#e0d0c0.*不调整家具清单/);
    expect(get(docs, "账号风格 · 我的奶油风").snippet).toMatch(/可选风格.*#002244/);
    expect(docs.filter(doc => doc.source === "style" && doc.snippet.includes("正在使用"))).toHaveLength(1);
    const fallback = catalogDocuments({ design: { ...design, styleId: "missing" } });
    expect(get(fallback, "内置风格 · 默认配色").snippet).toContain("当前方案正在使用");
  });

  it("不向检索结果复制原始路径、资产、用户联系方式、模型与内部标识，且引用稳定", () => {
    const design = blankDesign(), mine = account();
    const item: LibraryItem = {
      ...chair, name: "https://hidden.invalid/private", catalogId: "private-user-guid", category: "private@hidden.invalid",
      imageUrl: "https://hidden.invalid/2d", image3dUrl: "https://hidden.invalid/3d",
    };
    mine.furniture.push(item);
    design.rooms[0].name = "13812345678";
    design.costSettings = { labor: [{ id: "hidden-id", name: "私人施工联系人", amount: 800 }] };
    const docs = catalogDocuments({ design, library: mine });
    expect(JSON.stringify(docs)).not.toMatch(/hidden|private|13812345678|私人施工联系人|imageUrl|model3d/);
    expect(docs.every(doc => doc.snippet.length <= 450)).toBe(true);
    expect(new Set(docs.map(doc => doc.id)).size).toBe(docs.length);
    expect(catalogDocuments({ design, library: mine })).toEqual(docs);
  });
});
