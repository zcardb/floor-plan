import { describe, expect, it } from "vitest";
import { inRoom, rect } from "@/lib/floor-plan/geometry";
import { blankDesign, designForTemplate } from "@/lib/floor-plan/templates";
import { interiorPose } from "../model/render-camera";

describe("效果图室内机位", () => {
  it("四个角度取景在房间内，保持眼高、对焦与原始方案不变", () => {
    const design = designForTemplate("reference");
    const before = structuredClone(design);
    const room = design.rooms.find(r => r.name === "客厅")!;
    const poses = [0, 1, 2, 3].map(angle => interiorPose(design, room, angle)!);
    expect(new Set(poses.map(p => p.position.join(","))).size).toBe(4);
    for (const pose of poses) {
      const [x, y, z] = pose.position;
      expect(inRoom([x * 1000, z * 1000], room)).toBe(true);
      expect(y).toBeLessThan(design.height / 1000);
      expect(pose.target).toEqual(poses[0].target);
    }
    expect(design).toEqual(before);
  });

  it("避开内洞及高柜，无法安全放置相机时让视图回落斜视", () => {
    const design = blankDesign();
    const room = design.rooms[0];
    room.rings.push(rect(2300, 2200, 1200, 1200));
    const pose = interiorPose(design, room, 0)!;
    expect(inRoom([pose.position[0] * 1000, pose.position[2] * 1000], room)).toBe(true);
    design.furniture.push({
      id: "cab", name: "柜", type: "wardrobe", cx: 3000, cy: 3000, rot: 0,
      w: 6000, d: 6000, height: 2200, color: "#aaaaaa",
    });
    expect(interiorPose(design, room, 0)).toBeNull();
  });
});
