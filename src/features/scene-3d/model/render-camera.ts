import { aabb, bbox, center, inRoom } from "@/lib/floor-plan/geometry";
import { furnitureHeight } from "@/lib/floor-plan/layout-rules";
import type { Design, Point, Room } from "@/lib/floor-plan/types";

export interface RenderCamera {
  roomId: string;
  mode: "interior" | "iso" | "top";
  angle: number;
  fieldOfView: number;
  exposure: number;
  reset: number;
}

/** 房间内侧四个取景方向。L 型房间要求镜头与对焦点之间的采样都在室内。 */
export function interiorPose(design: Design, room: Room, angle: number) {
  const [tx, tz] = center(room);
  const box = bbox(room.rings[0]);
  const width = box.x2 - box.x, depth = box.y2 - box.y;
  const eye = Math.min(1450, design.height * 0.6);
  const obstacles = design.furniture.filter(f => furnitureHeight(f) >= eye - 150).map(f => ({
    x: f.cx, z: f.cy, ...aabb(f),
  }));
  const sx = [1, -1, -1, 1][angle % 4], sz = [1, 1, -1, -1][angle % 4];
  let position: Point | undefined;
  let score = -Infinity;
  // 先找离目标有足够距离、面向房间主体的角落，避开柜体及高电器。
  for (const u of [.06, .2, .5, .8, .94]) {
    for (const v of [.06, .2, .5, .8, .94]) {
      const x = box.x + u * width, z = box.y + v * depth;
      if (!inRoom([x, z], room)) continue;
      const dx = x - tx, dz = z - tz;
      if (Math.hypot(dx, dz) < 100 || [.25, .5, .75].some(k => !inRoom([tx + dx * k, tz + dz * k], room))) continue;
      const blocked = obstacles.some(f => Math.abs(x - f.x) < f.hw + 80 && Math.abs(z - f.z) < f.hh + 80);
      const next = (sx * dx + sz * dz) / Math.max(width, depth) - (blocked ? 4 : 0);
      if (next > score) {
        position = [x, z];
        score = next;
      }
    }
  }
  if (!position || score < -2) return null;
  return {
    position: [position[0] / 1000, eye / 1000, position[1] / 1000] as const,
    target: [tx / 1000, eye * 0.00068, tz / 1000] as const,
  };
}
