/** Worker、浏览器共用。只接受逐项白名单，不将任意模型字段合并进方案。 */
type FurnitureFields = {
  name?: string; color?: string; w?: number; d?: number; height?: number; rot?: number;
};
export type DesignEdit =
  | { kind: "room"; id: string; name?: string; mat?: string }
  | ({ kind: "furniture"; id: string; roomId?: string; dx?: number; dy?: number } & FurnitureFields)
  | ({ kind: "add_furniture"; roomId: string; catalogId: string; cx?: number; cy?: number } & FurnitureFields)
  | { kind: "delete_furniture"; id: string };

const validText = (value: unknown, max = 100): value is string =>
  typeof value === "string" && value.length <= max && !!value.trim() && !/\p{Cc}/u.test(value);
const integer = (value: unknown, low = -100000, high = 100000): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= low && value <= high;

const common = ["name", "color", "w", "d", "height", "rot"];
const allowed = {
  room: ["kind", "id", "name", "mat"],
  furniture: ["kind", "id", "roomId", "dx", "dy", ...common],
  add_furniture: ["kind", "catalogId", "roomId", "cx", "cy", ...common],
  delete_furniture: ["kind", "id"],
};

function parseEdit(item: Record<string, unknown>): DesignEdit | null {
  const { kind, id, name, mat, color, dx, dy, cx, cy, catalogId, roomId } = item;
  if (kind !== "room" && kind !== "furniture" && kind !== "add_furniture" && kind !== "delete_furniture") return null;
  if (Object.keys(item).some(key => !allowed[kind].includes(key))) return null;
  const fields: FurnitureFields = {};
  if (name !== undefined) {
    if (!validText(name)) return null;
    fields.name = name.trim();
  }
  if (kind === "room") {
    if (!validText(id) || (!fields.name && mat === undefined)) return null;
    if (mat === undefined) return { kind, id, ...fields };
    return validText(mat) ? { kind, id, ...fields, mat } : null;
  }
  if (kind === "delete_furniture") return validText(id) ? { kind, id } : null;
  if (color !== undefined) {
    if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) return null;
    fields.color = color;
  }
  for (const prop of ["w", "d", "height", "rot"] as const) {
    const n = item[prop];
    if (n === undefined) continue;
    if (!integer(n, prop === "rot" ? 0 : 50, prop === "rot" ? 359 : prop === "height" ? 8000 : 20000)) return null;
    fields[prop] = n;
  }
  if (kind === "add_furniture") {
    if (!validText(roomId) || !validText(catalogId, 250)) return null;
    if (cx === undefined && cy === undefined) return { kind, catalogId, roomId, ...fields };
    return integer(cx) && integer(cy) ? { kind, catalogId, roomId, cx, cy, ...fields } : null;
  }
  if (!validText(id) || (!roomId && !dx && !dy && !Object.keys(fields).length)) return null;
  const edit: DesignEdit = { kind, id, ...fields };
  if (roomId !== undefined) {
    if (!validText(roomId)) return null;
    edit.roomId = roomId;
  }
  for (const axis of ["dx", "dy"] as const) {
    const delta = item[axis];
    if (delta === undefined) continue;
    if (!integer(delta)) return null;
    edit[axis] = delta;
  }
  return edit;
}

export function parseDesignEdits(value: unknown): DesignEdit[] | null {
  if (!Array.isArray(value) || !value.length || value.length > 20) return null;
  const edits: DesignEdit[] = [];
  const ids = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const edit = parseEdit(item);
    if (!edit) return null;
    if (edit.kind !== "add_furniture") {
      if (ids.has(edit.id)) return null;
      ids.add(edit.id);
    }
    edits.push(edit);
  }
  return edits;
}
