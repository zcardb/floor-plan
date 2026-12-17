import { describe, expect, it } from "vitest";
import { aabb, area, inRoom } from "@/lib/floor-plan/geometry";
import { layoutIssues, overlaps } from "@/lib/floor-plan/layout-rules";
import { validateDesign } from "@/lib/floor-plan/validation";
import { quickPlan } from "../model/quick-plan";

describe("本地文字起稿", () => {
  it("6 米 × 5 米单间：玄关柜贴近入户门，双人沙发在起居区，中央通道不被侵占", () => {
    const { design, summary, notes } = quickPlan("请设计 6 米 × 5 米的单间，入户有玄关柜，起居区放双人沙发，保留中间通道，布局尽量简洁。");
    expect(design).toMatchObject({ width: 6000, depth: 5000, templateId: "quick-plan" });
    expect(design.rooms).toHaveLength(1);
    expect(area(design.rooms[0])).toBeCloseTo(30);
    expect(design.furniture.map(item => item.name)).toEqual(["玄关柜", "双人沙发"]);
    expect(design.furniture[0].cy).toBeGreaterThan(4500);
    expect(design.furniture[1].catalogId).toBe("sofa:双人沙发");
    expect(design.openings.some(o => o.kind === "door")).toBe(true);
    expect(design.openings.some(o => o.kind === "window")).toBe(true);
    expect(design.furniture.every(f => Math.abs(f.cx - 3000) - aabb(f).hw >= 450)).toBe(true);
    expect(layoutIssues(design).issues).toEqual([]);
    expect(summary).toContain("30.0 ㎡");
    expect(notes.join("")).toContain("本地规则");
  });

  it.each([
    ["6000毫米×5000毫米单间", 6000, 5000],
    ["6000x5000mm", 6000, 5000],
    ["6米乘5000mm", 6000, 5000],
    ["六点五米乘以五米", 6500, 5000],
    ["长6.5米，宽5米", 6500, 5000],
    ["面宽8米，进深9000mm", 8000, 9000],
    ["８ｍ ✕ ６ｍ", 8000, 6000],
  ] as const)("解析 %s", (input, width, depth) => {
    expect(quickPlan(input).design).toMatchObject({ width, depth });
  });

  it.each([
    ["一室一厅", 1], ["8 m × 9 m 两居室", 2], ["12m × 10m 三室两厅两卫", 3], ["四房两厅", 4],
  ] as const)("复用户型范例并保持实际卧室数：%s", (input, count) => {
    const { design, notes } = quickPlan(input);
    expect(validateDesign(design).rooms.filter(room => room.name.includes("卧"))).toHaveLength(count);
    expect(design.furniture.every(f => design.rooms.some(r => inRoom([f.cx, f.cy], r)))).toBe(true);
    expect(design.furniture.some(item => design.furniture.some(other => other !== item && overlaps(item, other)))).toBe(false);
    expect(notes.join("")).toContain("1 卫");
    if (count === 2) expect(design).toMatchObject({ width: 8000, depth: 9000 });
    if (count === 3) expect(design).toMatchObject({ width: 12000, depth: 10000 });
  });

  it.each([
    ["90 ㎡ 两室两厅", 90], ["60平方米零售店", 60], ["85 平的工作室", 85], ["30000000mm²单间", 30],
  ] as const)("面积单独给出时按净面积估算：%s", (input, expected) => {
    const { design, notes } = quickPlan(input);
    const net = design.rooms.reduce((sum, room) => sum + area(room), 0);
    expect(net).toBeCloseTo(expected, 1);
    expect(notes.join("")).toContain("估算");
  });

  it.each(["90 ㎡ 两室两厅", "90m²2室1厅", "90m2 两居室", "九十平米两间卧室"])("面积后面的卧室数独立解析：%s", input => {
    const { design } = quickPlan(input);
    expect(design.rooms.filter(room => room.name.includes("卧"))).toHaveLength(2);
    expect(design.rooms.reduce((sum, room) => sum + area(room), 0)).toBeCloseTo(90, 1);
  });

  it("明确不要的家具不会因为关键词而加入单间", () => {
    const { design } = quickPlan("6×5 米单间，入户放玄关柜，不要沙发");
    expect(design.furniture.map(f => f.name)).toEqual(["玄关柜"]);
  });

  it("门店可用无墙分区表示样板展区，收银台在入口右侧", () => {
    const { design, notes } = quickPlan("10 m × 8 m 家居门店，入口右侧设收银台，划分三个样板展区。");
    expect(design).toMatchObject({ width: 10000, depth: 8000 });
    expect(design.rooms.filter(room => room.name.includes("展区"))).toHaveLength(3);
    expect(design.furniture.find(f => f.name === "收银台")!.cx).toBeGreaterThan(5000);
    expect(notes.join("")).toContain("示意");
    expect(layoutIssues(design).issues).toEqual([]);
  });

  it("目标矛盾或不支持的要求明确写入备注，不冒充已满足", () => {
    const small = quickPlan("4 × 4米五室两厅两卫，80平方米");
    expect(small.summary).toContain("4 卧住宅范例");
    expect(small.notes.join("")).toMatch(/不是原始尺寸.*最多支持 4.*实际净面积/);
    expect(quickPlan("60㎡零售店，环形通道和独立仓储间").notes.join("")).toContain("未单独分隔");
    expect(quickPlan("参考图片").notes.join("")).toContain("未识别附件");
    expect(quickPlan("单间 1.5×1.5 米，放玄关柜和双人沙发").notes.join("")).toContain("未放置");
  });
});
