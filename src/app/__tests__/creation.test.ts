import { describe, expect, it } from "vitest";
import { importDraft } from "@/features/dxf-import";
import { blankDesign } from "@/lib/floor-plan/templates";
import { serializeProjectJson } from "@/lib/drawing/drawing-export";
import { area } from "@/lib/floor-plan/geometry";
import { creationFileError, isPlan } from "../pages/creation-files";

/** 第三方 DXF：没有自家导出的内嵌元数据，只有墙面双线。 */
function drawing() {
  const box = (x: number, y: number, w: number, h: number) => {
    const points = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
    return points.flatMap(([a, b], i) => {
      const [c, d] = points[(i + 1) % points.length];
      return [0, "LINE", 8, "WALL", 10, a, 20, b, 11, c, 21, d];
    });
  };
  return new File([[
    0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 4, 0, "ENDSEC",
    0, "SECTION", 2, "ENTITIES",
    ...box(0, 0, 6480, 4480), ...box(240, 240, 2880, 4000), ...box(3360, 240, 2880, 4000),
    0, "ENDSEC", 0, "EOF",
  ].join("\n")], "双房.dxf");
}

describe("首页本地起稿入口", () => {
  it("无元数据 DXF 通过实际图层识别，不用模型也能得到可编辑的两房平面", async () => {
    const file = drawing();
    expect(creationFileError([file])).toBe("");
    expect(isPlan(file)).toBe(true);
    const { design, name, summary } = await importDraft(file);
    expect(name).toBe("双房");
    expect(design.rooms.map(area)).toEqual([11.52, 11.52]);
    expect(design.walls).toHaveLength(5);
    expect(summary).toContain("按 mm");
  });
  it("导出的 JSON 备份保留项目名称与原几何", async () => {
    const design = blankDesign();
    const file = new File([serializeProjectJson(design, "本地设计")], "方案.JSON");
    expect(isPlan(file)).toBe(true);
    const restored = await importDraft(file);
    expect(restored.name).toBe("本地设计");
    expect(restored.design).toEqual(design);
  });
  it("损坏图纸与未知版本不回退成默认模板", async () => {
    await expect(importDraft(new File(["0\nEOF"], "error.dxf"))).rejects.toThrow();
    await expect(importDraft(new File(["{\"version\":4}"], "error.json"))).rejects.toThrow();
  });
});
