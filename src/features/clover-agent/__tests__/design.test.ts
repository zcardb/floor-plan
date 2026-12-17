import { describe, expect, it, vi } from "vitest";
import { blankDesign } from "@/lib/floor-plan/templates";
import type { Design, Furniture } from "@/lib/floor-plan/types";
import { applyDesignEdits, designRevision, designSnapshot } from "../model/design";
import { parseDesignEdits } from "../model/design-edits";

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
  it("只接受明确的改名、改色、相对移动，名称按编辑器规则去掉首尾空格", () => {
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
