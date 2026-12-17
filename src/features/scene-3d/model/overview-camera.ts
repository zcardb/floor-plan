import { Vector3, type PerspectiveCamera } from "three";

type Bounds = Pick<DOMRectReadOnly, "left" | "right" | "top" | "bottom">;

/** 房间按面积从大到小占位；过界或与已占标签相交的标签不遮住其他房间。 */
export function visibleRoomLabels(rects: Bounds[], bounds: Bounds) {
  const shown: Bounds[] = [];
  return rects.map(rect => {
    if (rect.left >= rect.right || rect.left < bounds.left || rect.right > bounds.right ||
        rect.top < bounds.top || rect.bottom > bounds.bottom) return false;
    if (shown.some(b => b.left < rect.right + 2 && rect.left < b.right + 2 &&
                       b.top < rect.bottom + 2 && rect.top < b.bottom + 2)) return false;
    shown.push(rect);
    return true;
  });
}

/** 全屋包围盒以地面中心为原点，单位为米。视角足够时保持原有构图。 */
export function overviewOffset(
  camera: PerspectiveCamera, width: number, depth: number, height: number, top: boolean,
) {
  const base = Math.max(width, depth) * 1.15 + 3;
  const offset = top
    ? new Vector3(0, base, 0.001)
    : new Vector3(0.35, 0, 0.6).normalize().multiplyScalar(base * 0.7).setY(base);
  const back = offset.clone().normalize();
  const right = new Vector3(back.z, 0, -back.x).normalize();
  const up = new Vector3().crossVectors(back, right);
  const tanY = Math.tan(camera.fov * Math.PI / 360) * 0.92;
  const tanX = tanY * (camera.aspect > 0 ? camera.aspect : 1);
  const corner = new Vector3();
  let distance = offset.length();
  // 透视投影下近端更大，按每个角点各自的深度反求所需距离，不能只按平面长宽缩放。
  for (const x of [-width / 2, width / 2]) {
    for (const z of [-depth / 2, depth / 2]) {
      for (const y of [0, height]) {
        corner.set(x, y, z);
        const needed = Math.max(Math.abs(corner.dot(right)) / tanX, Math.abs(corner.dot(up)) / tanY);
        distance = Math.max(distance, corner.dot(back) + needed);
      }
    }
  }
  return back.multiplyScalar(distance);
}
