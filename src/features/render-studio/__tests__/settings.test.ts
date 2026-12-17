import { describe, expect, it } from "vitest";
import { designForTemplate } from "@/lib/floor-plan/templates";
import { historyScope, updateHistory, type RenderRecord } from "../model/history";
import { changeView, startingCamera } from "../model/settings";

describe("效果图参数", () => {
  it("优先取景已选房间，其次客厅；全屋不进入室内机位", () => {
    const design = designForTemplate("reference");
    const kitchen = design.rooms.find(room => room.name === "厨房")!;
    const living = design.rooms.find(room => room.name === "客厅")!;
    expect(startingCamera(design.rooms, kitchen.id).roomId).toBe(kitchen.id);
    const camera = startingCamera(design.rooms, "removed");
    expect(camera.roomId).toBe(living.id);
    expect(changeView(camera, "interior", "")).toMatchObject({ mode: "iso", roomId: "" });
    expect(changeView(camera, "top")).toMatchObject({ mode: "top", roomId: living.id });
  });

  it("游客、登录用户和同名项目的本地历史按账号项目组合隔离", () => {
    expect(historyScope("home")).not.toBe(historyScope("home", "guest"));
    expect(historyScope("client:room", "a")).not.toBe(historyScope("room", "a:client"));
    expect(historyScope("home", "a")).not.toBe(historyScope("home", "b"));
  });

  it("历史按出图顺序去重，保留最近十二张，删除只影响指定记录", () => {
    const record = (number: number): RenderRecord => ({
      id: String(number), createdAt: number, image: new Blob(["png"]), caption: "客厅", fileName: "test.png",
    });
    let records: RenderRecord[] = [];
    for (let i = 0; i < 15; i++) records = updateHistory(records, { add: record(i) });
    expect(records).toHaveLength(12);
    expect(records[0].id).toBe("14");
    expect(records[11].id).toBe("3");
    const replayed = updateHistory(records, { add: record(14) });
    expect(replayed.map(r => r.id)).toEqual(records.map(r => r.id));
    const removed = updateHistory(records, { remove: "12" });
    expect(removed).toHaveLength(11);
    expect(removed.some(item => item.id === "12")).toBe(false);
    expect(records).toHaveLength(12);
  });
});
