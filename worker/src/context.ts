import type { MessageContext, DraftTurn, SteerTarget } from "../../src/features/clover-agent/model/protocol";
import { uuid } from "./ticket";

export function validSteerTarget(value: SteerTarget) {
  return uuid(value?.turnId) && (value.actionId === undefined || uuid(value.actionId)) &&
    (value.feedback === undefined || (value.actionId !== undefined &&
      typeof value.feedback === "string" && value.feedback.length <= 500));
}

const valid = (text: unknown, limit: number): text is string =>
  typeof text === "string" && text.trim().length > 0 && text.length <= limit;

export function messageContext({ assistant, knowledge }: MessageContext): MessageContext | null {
  const context: MessageContext = {};
  if (assistant !== undefined) {
    if (!valid(assistant?.name, 60) || typeof assistant.prompt !== "string" || assistant.prompt.length > 16000) return null;
    context.assistant = { name: assistant.name, prompt: assistant.prompt };
  }
  if (knowledge !== undefined) {
    if (!Array.isArray(knowledge) || knowledge.length > 6 || knowledge.some(hit =>
      !valid(hit?.title, 225) || !valid(hit?.snippet, 900) ||
      !["knowledge", "material", "furniture", "style", "budget"].includes(hit.source))) return null;
    context.knowledge = knowledge.map(({ source, title, snippet }) => ({ source, title, snippet }));
  }
  return context;
}

export function isDraft(turns: unknown): turns is DraftTurn[] {
  return Array.isArray(turns) && turns.length >= 2 && turns.length <= 12 && turns.length % 2 === 0 &&
    turns.every((turn, i) => turn?.role === (i % 2 ? "assistant" : "user") && valid(turn.text, 4000));
}
