import { describe, expect, it, vi } from "vitest";
import { blankDesign, designForTemplate } from "@/lib/floor-plan/templates";
import { inRoom, rect } from "@/lib/floor-plan/geometry";
import { overlaps, roomLayout, violationsOf } from "@/lib/floor-plan/layout-rules";
import { validateDesign } from "@/lib/floor-plan/validation";
import type { Design, Furniture } from "@/lib/floor-plan/types";
import { applyDesignEdits, designRevision, designSnapshot } from "../model/design";
import { parseDesignEdits, type DesignEdit } from "../model/design-edits";

const roomEdit = { kind: "room", id: "r", name: "起居室" } as const;
const furnitureEdit = { kind: "furniture", id: "a", name: "小茶几", color: "#A1B2C3", dx: 250, dy: -100 } as const;

function plan(): Design {
  const design = blankDesign({ width: 6000, depth: 4000 });
  design.rooms[0].id = "r";
  const item: Furniture = {
    id: "a", type: "coffeetable", name: "茶几", color: "#ffffff",
    cx: 1500, cy: 1000, w: 800, d: 500, rot: 0,
    imageUrl: "https://example.invalid/private", catalogId: "private",
  };
  design.furniture = [item, { ...item, id: "b", cx: 4000 }];
  return design;
}

describe("方案修改协议", () => {
  it("接受明确的改名、改色、相对移动，名称按编辑器规则去掉首尾空格", () => {
    expect(parseDesignEdits([{ ...roomEdit, name: "  起居室 " }, furnitureEdit])).toEqual([roomEdit, furnitureEdit]);
    const move = { kind: "furniture", id: "a", dy: -1 };
    expect(parseDesignEdits([move])).toEqual([move]);
  });

  it("任何一项非法都拒绝整组，不能传入方案对象或混入额外字段", () => {
    for (const edit of [
      null, [], "a", { ...roomEdit, id: "" }, { ...roomEdit, id: "x".repeat(101) },
      { ...roomEdit, kind: "wall" }, { ...roomEdit, name: " " }, { ...roomEdit, name: "玄\n关" },
      { ...roomEdit, name: "x".repeat(101) }, { ...roomEdit, color: "#ff0000" },
      { ...furnitureEdit, color: "red" }, { ...furnitureEdit, dx: 1.5 },
      { ...furnitureEdit, dx: 100001 }, { ...furnitureEdit, dy: Infinity },
      { ...furnitureEdit, dx: "40" }, { ...furnitureEdit, color: null },
      { ...furnitureEdit, cx: 100 }, { ...furnitureEdit, imageUrl: "https://example.invalid" },
      { kind: "furniture", id: "a" }, { kind: "furniture", id: "a", dx: 0, dy: 0 },
    ]) expect(parseDesignEdits([edit])).toBeNull();
    expect(parseDesignEdits({ edits: [roomEdit] })).toBeNull();
    expect(parseDesignEdits([])).toBeNull();
    expect(parseDesignEdits([roomEdit, roomEdit])).toBeNull();
    expect(parseDesignEdits([roomEdit, { ...furnitureEdit, delete: true }])).toBeNull();
    expect(parseDesignEdits(Array.from({ length: 21 }, (_, i) => ({ ...roomEdit, id: String(i) })))).toBeNull();
  });
});

describe("目录选品、家具放置与地材", () => {
  const table = { kind: "add_furniture", catalogId: "table:餐桌", roomId: "r" } as const;
  const chair = { ...table, catalogId: "chair:餐椅" };
  const run = (design: Design, edits: DesignEdit[]) => {
    const commit = vi.fn();
    const result = applyDesignEdits(design, designRevision(design), edits, commit);
    expect(result.ok, result.message).toBe(true);
    expect(commit).toHaveBeenCalledOnce();
    return commit.mock.calls[0][0] as Design;
  };

  it("选择已知目录，自动补一桌四椅，重复预览与确认除 ID 外一致，不修改原方案", () => {
    const design = blankDesign();
    design.rooms[0].id = "r";
    const edits: DesignEdit[] = [chair, table, chair, chair, chair, { kind: "room", id: "r", mat: "walnut" }];
    const next = run(design, edits), preview = run(design, edits);
    expect(next.furniture).toHaveLength(5);
    expect(next.rooms[0].mat).toBe("walnut");
    expect(design.rooms[0].mat).toBe("wood");
    expect(design.furniture).toHaveLength(0);
    expect(new Set(next.furniture.map(f => f.id)).size).toBe(5);
    expect(validateDesign(next).furniture).toHaveLength(5);
    expect(next.furniture.map(({ id, ...item }) => item)).toEqual(preview.furniture.map(({ id, ...item }) => item));
    expect(next.furniture.every(item => !next.furniture.some(other => other !== item && overlaps(item, other)))).toBe(true);
  });

  it("将示例户型餐厅的冰箱移至厨房并调整尺寸，避开橱柜、墙体、门窗，靠实墙", () => {
    const design = designForTemplate("reference");
    const fridge = design.furniture.find(f => f.type === "fridge")!;
    const kitchen = design.rooms.find(r => r.name === "厨房")!;
    const move = { kind: "furniture", id: fridge.id, roomId: kitchen.id, w: 600, d: 600, height: 1750 } as const;
    const refuse = vi.fn();
    expect(applyDesignEdits(design, designRevision(design), [move], refuse).ok).toBe(false);
    expect(refuse).not.toHaveBeenCalled();
    const next = run(design, [{ ...move, w: 400, d: 450, height: 1250 }]);
    const moved = next.furniture.find(f => f.id === fridge.id)!;
    expect(inRoom([moved.cx, moved.cy], kitchen)).toBe(true);
    expect(moved).toMatchObject({ w: 400, d: 450, height: 1250 });
    expect(violationsOf(moved, roomLayout(next, kitchen))).toEqual([]);
    expect(next.furniture.filter(f => f !== moved).some(f => overlaps(moved, f))).toBe(false);
  });

  it("从餐厅移动并调整冰箱，同时为腾出的空间补桌椅，一轮只提交一次", () => {
    const design = blankDesign({ width: 8200, depth: 5200 });
    design.walls.push({ id: "partition", a: [3100, 0], b: [3100, 5200], thickness: 200, kind: "partition" });
    design.rooms = [
      { id: "kitchen", name: "厨房", rings: [rect(0, 0, 3000, 5200)], mat: "tile800" },
      { id: "r", name: "餐厅", rings: [rect(3200, 0, 5000, 5200)], mat: "wood" },
    ];
    design.furniture = [{ id: "fridge", name: "冰箱", type: "fridge", w: 700, d: 700, cx: 5700, cy: 2600, rot: 0, color: "#eeeeee" }];
    const result = run(design, [table, chair, chair, { kind: "furniture", id: "fridge", w: 850, d: 650, height: 1800, roomId: "kitchen" }]);
    expect(result.furniture).toHaveLength(4);
    const [fridge, diningTable] = result.furniture;
    expect(fridge).toMatchObject({ id: "fridge", w: 850, d: 650, height: 1800 });
    expect(inRoom([fridge.cx, fridge.cy], design.rooms[0])).toBe(true);
    expect(diningTable).toMatchObject({ cx: 5700, cy: 2600 });
    expect(validateDesign(result).furniture).toHaveLength(4);
  });

  it("整批删除、旋转和改尺寸，保留其余手动属性", () => {
    const design = plan();
    const next = run(design, [
      { kind: "delete_furniture", id: "b" },
      { kind: "furniture", id: "a", rot: 90, w: 900, height: 550, d: 400, dx: 2500 },
    ]);
    expect(next.furniture).toEqual([{ ...design.furniture[0], rot: 90, w: 900, height: 550, d: 400, cx: 4000 }]);
    expect(design.furniture).toHaveLength(2);
  });

  it("拒绝目录外物品、越界或重叠、层高不符、无效地材及组合和楼梯删除", () => {
    const design = plan(), commit = vi.fn();
    design.furniture[0].groupId = "g";
    design.furniture[1].type = "stairs";
    const invalid: DesignEdit[] = [
      { ...table, catalogId: "unknown" }, { ...table, roomId: "missing" },
      { ...table, cx: 0, cy: 0 }, { ...table, cx: 1500, cy: 1000 },
      { ...table, height: 3000 }, { ...table, w: 15000 },
      { kind: "room", id: "r", mat: "constructor" },
      { kind: "delete_furniture", id: "a" }, { kind: "delete_furniture", id: "b" },
      { kind: "furniture", id: "a", rot: 90 }, { kind: "furniture", id: "b", w: 800 },
    ];
    for (const edit of invalid) expect(applyDesignEdits(design, designRevision(design), [edit], commit).ok).toBe(false);
    expect(commit).not.toHaveBeenCalled();
  });

  it("不能由模型指定新增 ID、注入资产、只给单轴坐标、越界尺寸或同轮先改后删", () => {
    for (const field of [{ id: "a" }, { imageUrl: "https://example.invalid" }, { cx: 100 }, { w: 49 },
      { height: 9000 }, { rot: 360 }, { rot: NaN }, { d: 20001 }, { dx: 20 }, { roomId: "" }]) {
      expect(parseDesignEdits([{ ...table, ...field }])).toBeNull();
    }
    expect(parseDesignEdits([furnitureEdit, { kind: "delete_furniture", id: "a" }])).toBeNull();
    expect(parseDesignEdits([{ kind: "delete_furniture", id: "a", name: "x" }])).toBeNull();
    expect(parseDesignEdits([{ kind: "delete_room", id: "r" }])).toBeNull();
  });

  it("快照只提供允许选用的目录、开口、地面和锁定信息，手动改地材后旧提案不能执行", () => {
    const design = plan();
    design.openings.push({ id: "o", wallId: "outer-0", kind: "window", offset: 1000, width: 800 });
    design.furniture[0].groupId = "g";
    const snapshot = designSnapshot(design);
    expect(snapshot.furniture[0].geometryLocked).toBe(true);
    expect(snapshot.openings[0]).toMatchObject({ kind: "window", width: 800 });
    expect(snapshot.floors.some(f => f.id === "walnut")).toBe(true);
    expect(snapshot.catalog.some(f => f.id === table.catalogId)).toBe(true);
    expect(snapshot.catalog.some(f => f.id.startsWith("stairs:"))).toBe(false);
    const revision = designRevision(design);
    design.rooms[0].mat = "tile800";
    expect(applyDesignEdits(design, revision, [roomEdit], vi.fn()).ok).toBe(false);
  });
});

describe("对话方案快照", () => {
  it("只包含可用空间、家具位置等必要字段，不带图片地址、目录或报价", () => {
    const design = plan();
    design.costSettings = { labor: [{ id: "x", name: "private", amount: 200 }] };
    const snapshot = designSnapshot(design);
    expect(snapshot).toMatchObject({
      unit: "mm", truncated: false,
      rooms: [{ id: "r", name: "房间 1", areaM2: 24 }],
    });
    expect(snapshot.furniture[0]).toMatchObject({ id: "a", roomId: "r", cx: 1500, cy: 1000 });
    expect(JSON.stringify(snapshot)).not.toMatch(/private|catalogId|imageUrl|costSettings/);
  });

  it("超长列表明确标记截断，保留被评论对象且不改变画布层级", () => {
    const design = plan();
    design.furniture = Array.from({ length: 110 }, (_, i) => ({ ...design.furniture[0], id: String(i) }));
    const snapshot = designSnapshot(design, ["109"]);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.furniture).toHaveLength(100);
    expect(snapshot.furniture.some((item) => item.id === "109")).toBe(true);
    expect(design.furniture[0].id).toBe("0");
  });

  it("给出房间外框、门内通行点和已有布局冲突，便于判断动线", () => {
    const design = plan();
    design.openings.push({ id: "door", wallId: "outer-0", offset: 1620, width: 900, kind: "door" });
    design.furniture[0].cy = 250;
    const snapshot = designSnapshot(design);
    expect(snapshot.rooms[0]).toMatchObject({
      bounds: { x: 0, y: 0, x2: 6000, y2: 4000 }, doors: [[1500, 150]],
    });
    expect(snapshot.furniture[0].conflicts).toContain("挡住门口通行区");
  });

  it("长名称、组合和房间 ID 不会让快照超过 Worker 传输上限", () => {
    const design = plan();
    design.rooms[0].id = "r".repeat(100);
    design.furniture = Array.from({ length: 100 }, (_, index) => ({
      ...design.furniture[0], id: String(index).padStart(100, "0"), name: "柜".repeat(100), groupId: "g".repeat(100),
    }));
    const lastId = design.furniture[99].id;
    const snapshot = designSnapshot(design, [lastId]);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.furniture.some((item) => item.id === lastId)).toBe(true);
    expect(JSON.stringify(snapshot).length).toBeLessThanOrEqual(50000);
  });
});

describe("确认后的受控修改", () => {
  it("一次提交多项变更，撤销快照是原方案；不可重复应用同一修改", () => {
    const design = plan(), original = structuredClone(design);
    const revision = designRevision(design);
    expect(designRevision(original)).toBe(revision);
    const commit = vi.fn();
    expect(applyDesignEdits(design, revision, [roomEdit, furnitureEdit], commit).ok).toBe(true);
    expect(commit).toHaveBeenCalledOnce();
    const [next, before] = commit.mock.calls[0] as [Design, Design];
    expect(before).toBe(design);
    expect(before).toEqual(original);
    expect(next.furniture[0]).toEqual({ ...original.furniture[0], name: "小茶几", color: "#A1B2C3", cx: 1750, cy: 900 });
    expect(next.rooms[0].name).toBe("起居室");
    expect(applyDesignEdits(next, revision, [roomEdit, furnitureEdit], commit).ok).toBe(false);
    expect(commit).toHaveBeenCalledOnce();
  });

  it("用户手动修改后，拒绝旧提议，不回滚任何用户操作", () => {
    const design = plan(), revision = designRevision(design);
    design.furniture[0].color = "#102030";
    const commit = vi.fn();
    expect(applyDesignEdits(design, revision, [furnitureEdit], commit).ok).toBe(false);
    expect(commit).not.toHaveBeenCalled();
    expect(design.furniture[0].color).toBe("#102030");
  });

  it("对象缺失、移动越界、家具重叠、组合或楼梯移位全都不能部分提交", () => {
    const design = plan(), commit = vi.fn();
    const rejectMove = (id: string, dx: number) => {
      const edit = { kind: "furniture", id, dx } as const;
      expect(applyDesignEdits(design, designRevision(design), [roomEdit, edit], commit).ok).toBe(false);
      expect(design.rooms[0].name).toBe("房间 1");
    };
    rejectMove("missing", 100);
    rejectMove("a", -1450);
    rejectMove("a", 2500);
    design.furniture[0].groupId = "group";
    rejectMove("a", 100);
    delete design.furniture[0].groupId;
    design.furniture[0].type = "stairs";
    rejectMove("a", 100);
    expect(commit).not.toHaveBeenCalled();
  });

  it("禁止移入墙体、挡门，但仅改色不受既有布局问题影响", () => {
    const design = plan(), commit = vi.fn();
    design.walls.push({ id: "inner", a: [3000, 0], b: [3000, 1000], thickness: 200, kind: "partition" });
    design.openings.push({ id: "door", wallId: "outer-0", offset: 1620, width: 900, kind: "door" });
    const revision = designRevision(design);
    expect(applyDesignEdits(design, revision, [{ kind: "furniture", id: "a", dx: 1500 }], commit).ok).toBe(false);
    expect(applyDesignEdits(design, revision, [{ kind: "furniture", id: "a", dy: -750 }], commit).ok).toBe(false);
    expect(applyDesignEdits(design, revision, [{ kind: "furniture", id: "a", color: "#223344" }], commit).ok).toBe(true);
    expect(commit).toHaveBeenCalledOnce();
  });

  it("按整组最终位置校验，交换两个家具位置不会因中间状态误报重叠", () => {
    const design = plan(), commit = vi.fn();
    expect(applyDesignEdits(design, designRevision(design), [
      { kind: "furniture", id: "a", dx: 2500 },
      { kind: "furniture", id: "b", dx: -2500 },
    ], commit).ok).toBe(true);
    expect(commit).toHaveBeenCalledOnce();
  });
});
