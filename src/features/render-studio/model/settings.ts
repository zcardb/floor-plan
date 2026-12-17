import { area } from "@/lib/floor-plan/geometry";
import type { Room } from "@/lib/floor-plan/types";
import type { SceneOptions } from "@/features/scene-3d";

export type RenderCamera = NonNullable<SceneOptions["photo"]>;
export const viewNames = { interior: "室内", iso: "斜视", top: "俯视" };
export const qualityOptions = [1280, 1920, 2560] as const;

export function startingCamera(rooms: Room[], initialRoomId?: string): RenderCamera {
  const ordered = rooms.filter(room => room.counted !== false).sort((a, b) => area(b) - area(a));
  const main = rooms.find(room => room.id === initialRoomId) ?? ordered.find(r => /客厅|起居/.test(r.name)) ?? ordered[0];
  return {
    roomId: main?.id ?? "",
    mode: main ? "interior" : "iso",
    fieldOfView: main ? 62 : 45,
    angle: 1, exposure: 1, reset: 0,
  };
}

export function changeView(camera: RenderCamera, mode: RenderCamera["mode"], roomId = camera.roomId): RenderCamera {
  const view = !roomId && mode === "interior" ? "iso" : mode;
  return { ...camera, mode: view, roomId, angle: 1, fieldOfView: view === "interior" ? 62 : 45 };
}
