import { describe, expect, it } from "vitest";
import { blankDesign, designForTemplate } from "@/lib/floor-plan/templates";
import { designRevision, type DesignEdit } from "../model/design";
import { evaluateProposal } from "../model/preview";

function proposal(before: ReturnType<typeof blankDesign>, edits: DesignEdit[]) {
  return { v: 1, type: "proposal", seq: 3, turnId: "turn", actionId: "edit", text: "检查", edits,
    designRevision: designRevision(before) } as const;
}

describe("方案对比", () => {
  it("只预览，能定位新增项，手工修改后不复用旧候选", () => {
    const before = blankDesign();
    const roomId = before.rooms[0].id;
    const intent = proposal(before, [
      { kind: "add_furniture", catalogId: "table:餐桌", roomId },
      { kind: "room", id: roomId, mat: "walnut" },
    ]);
    const preview = evaluateProposal(before, intent);
    expect(preview.targets.map(t => t.id)).toEqual([preview.after!.furniture[0].id, roomId]);
    expect(preview.targets[0].roomId).toBe(roomId);
    expect(before.furniture).toHaveLength(0);
    expect(before.rooms[0].mat).toBe("wood");
    before.rooms[0].name = "书房";
    const old = evaluateProposal(before, intent);
    expect(old.after).toBeUndefined();
    expect(old.failure).toContain("方案已变化");
  });

  it("对删除操作定位原方案，校验失败不显示半成品", () => {
    const before = designForTemplate("reference");
    const fridge = before.furniture.find(f => f.type === "fridge")!;
    const deletion = { kind: "delete_furniture", id: fridge.id } as const;
    const preview = evaluateProposal(before, proposal(before, [deletion]));
    expect(preview.removals).toBe(1);
    expect(preview.targets[0]).toMatchObject({ id: fridge.id, point: [fridge.cx, fridge.cy], removed: true });
    const invalid = evaluateProposal(before, proposal(before, [deletion, { kind: "room", id: "missing", name: "餐厅" }]));
    expect(invalid.after).toBeUndefined();
    expect(invalid.targets).toEqual([]);
    expect(before.furniture).toContain(fridge);
  });
});
