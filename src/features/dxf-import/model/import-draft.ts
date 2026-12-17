import { parseDesignFile } from "./design-import";
import { guessRoles, recognizeDxf } from "./external-dxf/recognize";

export async function importDraft(file: File) {
  const plan = await parseDesignFile(file);
  const name = plan.name.slice(0, 80);
  if (plan.kind === "design") return {
    name, design: plan.design,
    summary: "已还原方案，包含 " + plan.design.rooms.length + " 个房间、" + plan.design.furniture.length + " 件家具。",
  };
  const { unit, unitDetected, layers, segments } = plan.source;
  const roles = guessRoles(layers.map(layer => layer.name));
  const { design, warnings, stats } = recognizeDxf(segments, { roles, unit });
  if (!stats.rooms) throw new Error("没有识别到闭合房间，请从项目管理导入并核对图层和单位");
  const summary = "按 " + unit + " 识别到 " + stats.rooms + " 个房间、" + stats.walls + " 段墙、" +
    stats.doors + " 扇门、" + stats.windows + " 扇窗。保留图纸几何，进入项目后可继续布置。";
  return { name, design, summary, notes: unitDetected ? warnings : ["图纸未声明单位，已估算为 " + unit + "，请核对净尺寸。", ...warnings] };
}
