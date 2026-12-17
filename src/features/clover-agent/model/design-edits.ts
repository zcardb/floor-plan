/** Worker 和浏览器共用。只允许白名单操作，不接受任意对象补丁或绝对坐标。 */
export type DesignEdit =
  | { kind: "room"; id: string; name: string }
  | { kind: "furniture"; id: string; name?: string; color?: string; dx?: number; dy?: number };

const validText = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 100 && !!value.trim() && !/\p{Cc}/u.test(value);
const validDelta = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && Math.abs(value) <= 100000;

export function parseDesignEdits(value: unknown): DesignEdit[] | null {
  if (!Array.isArray(value) || !value.length || value.length > 20) return null;
  const edits: DesignEdit[] = [];
  const ids = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const { kind, id, name, color, dx, dy } = item as Record<string, unknown>;
    if (!validText(id) || ids.has(id)) return null;
    ids.add(id);
    if (kind === "room") {
      if (!validText(name) || Object.keys(item).some((key) => !["kind", "id", "name"].includes(key))) return null;
      edits.push({ kind, id, name: name.trim() });
    } else if (kind === "furniture") {
      if (Object.keys(item).some((key) => !["kind", "id", "name", "color", "dx", "dy"].includes(key))) return null;
      const edit: DesignEdit = { kind, id };
      if (name !== undefined) {
        if (!validText(name)) return null;
        edit.name = name.trim();
      }
      if (color !== undefined) {
        if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) return null;
        edit.color = color;
      }
      if (dx !== undefined) {
        if (!validDelta(dx)) return null;
        edit.dx = dx;
      }
      if (dy !== undefined) {
        if (!validDelta(dy)) return null;
        edit.dy = dy;
      }
      if (!edit.name && !edit.color && !edit.dx && !edit.dy) return null;
      edits.push(edit);
    } else return null;
  }
  return edits;
}
