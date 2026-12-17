import type { Design, Point } from "@/lib/floor-plan/types";
import { inRoom } from "@/lib/floor-plan/geometry";
import { targetAnchor } from "./comments";
import { applyDesignEdits } from "./design";
import type { ServerMessage } from "./protocol";

export type PreviewMode = "before" | "after" | null;
type Proposal = Extract<ServerMessage, { type: "proposal" }>;

export type ProposalReview = {
  actionId: string;
  before: Design;
  after?: Design;
  failure?: string;
  count: number;
  removals: number;
  targets: { id: string; point: Point; roomId?: string; removed: boolean }[];
  focus?: (index: number) => void;
  mode: PreviewMode;
  setMode: (value: PreviewMode) => void;
};

/** Validate like a real edit, but keep the candidate outside undo, persistence and export. */
export function evaluateProposal(before: Design, proposal: Proposal) {
  const { actionId, designRevision, edits } = proposal;
  let after: Design | undefined;
  const result = applyDesignEdits(before, designRevision, edits, next => { after = next; });
  const removals = edits.filter(edit => edit.kind === "delete_furniture").length;
  const targets: ProposalReview["targets"] = [];
  if (after) {
    const known = new Set(before.furniture.map(item => item.id));
    const added = after.furniture.filter(item => !known.has(item.id));
    for (const edit of edits) {
      if (edit.kind === "room") {
        const point = targetAnchor(after, { kind: "room", id: edit.id });
        if (point) targets.push({ id: edit.id, roomId: edit.id, point, removed: false });
        continue;
      }
      const removed = edit.kind === "delete_furniture";
      const source = removed ? before : after;
      const item = edit.kind === "add_furniture"
        ? added.splice(added.findIndex(f => f.catalogId === edit.catalogId), 1)[0]
        : source.furniture.find(f => f.id === edit.id);
      if (!item) continue;
      const point: Point = [item.cx, item.cy];
      targets.push({ id: item.id, point, removed, roomId: source.rooms.find(room => inRoom(point, room))?.id });
    }
  }
  return { before, after, actionId, count: edits.length, removals, targets, failure: result.ok ? undefined : result.message };
}
