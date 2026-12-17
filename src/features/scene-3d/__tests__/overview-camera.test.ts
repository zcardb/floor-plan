import { PerspectiveCamera, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { overviewOffset, visibleRoomLabels } from "../model/overview-camera";

describe("3D 全屋取景", () => {
  it("优先保留大房间标签，跳过越界、零宽及相邻冲突标签，下一次重新计算", () => {
    const bounds = { left: 0, right: 300, top: 0, bottom: 200 };
    const room = { left: 30, right: 100, top: 80, bottom: 100 };
    const near = { ...room, left: 98, right: 145 };
    expect(visibleRoomLabels([
      room, near, { ...room, right: 30 }, { ...room, left: -2 },
      { ...room, top: 180, bottom: 201 }, { ...room, top: 104, bottom: 124 },
    ], bounds)).toEqual([true, false, false, false, false, true]);
    expect(visibleRoomLabels([near], bounds)).toEqual([true]);
  });
  it.each([
    [390, 792, 12.33, 11.04],
    [320, 740, 50, 50],
    [1066, 868, 12.33, 11.04],
    [726, 868, 12.33, 11.04],
    [1024, 360, 3, 26],
  ])("画布 %d × %d：斜视和俯视都保留完整外墙和层高", (w, h, width, depth) => {
    const camera = new PerspectiveCamera(45, w / h, 0.05, 500);
    const target = new Vector3(11, 0, -2);
    for (const top of [true, false]) {
      const offset = overviewOffset(camera, width, depth, 3, top);
      camera.position.copy(target).add(offset);
      camera.lookAt(target);
      camera.updateMatrixWorld();
      for (const x of [-width / 2, width / 2]) {
        for (const y of [0, 3]) {
          for (const z of [-depth / 2, depth / 2]) {
            const point = new Vector3(x, y, z).add(target).project(camera);
            expect(Math.abs(point.x)).toBeLessThan(0.93);
            expect(Math.abs(point.y)).toBeLessThan(0.93);
            expect(Math.abs(point.z)).toBeLessThan(1);
          }
        }
      }
    }
  });

  it("画布变窄只后退，不改变方向；足够宽时保留原始构图", () => {
    const camera = new PerspectiveCamera(45, 1.8);
    const wide = overviewOffset(camera, 12, 5, 2.8, false);
    expect(wide.y).toBeCloseTo(12 * 1.15 + 3);
    camera.aspect = 0.45;
    const portrait = overviewOffset(camera, 12, 5, 2.8, false);
    expect(portrait.length()).toBeGreaterThan(wide.length());
    expect(portrait.normalize().distanceTo(wide.normalize())).toBeLessThan(1e-8);
  });
});
