import { lazy } from "react";
export { seedDraft } from "./api/socket";
export { ChatModelMenu } from "./components/chat-model-menu";
export { readChatModel, rememberChatModel } from "./model/model-preferences";
export { findChatModel } from "./model/models";

const loadChat = () => import("./components/clover-chat-column");
export const CloverChatColumn = lazy(() => loadChat().then(m => ({ default: m.CloverChatColumn })));
export const CommentComposer = lazy(() => loadChat().then(m => ({ default: m.CommentComposer })));
export const AssistantMenu = lazy(() => import("./components/assistant-menu").then(m => ({ default: m.AssistantMenu })));
export { beginProjectChat, transferGuestDraft, useCloverAgent } from "./hooks/use-clover-agent";
export { applyDesignEdits, designRevision } from "./model/design";
export type { CloverAgent, CloverAgentPin, AgentCommentView } from "./hooks/use-clover-agent";
export {
  targetLabel,
  targetExists,
  targetAnchor,
  COMMENT_LIMITS,
  COMMENT_PHASES,
  nextCommentPhase,
  sendIntent,
  commentsReducer,
  initialCommentsState,
} from "./model/comments";
export type { AgentComment, CommentImage, CommentPhase, CommentTarget } from "./model/comments";
export { CONNECTION_STATES, CONNECTION_LABELS, connectionMachine } from "./model/connection";
export type { ConnectionState } from "./model/connection";
export { parseServerMessage, encodeClientMessage, PROTOCOL_VERSION } from "./model/protocol";
export type { ClientMessage, ServerMessage } from "./model/protocol";
export { requestSessionTicket, CLOVER_SESSION_FUNCTION } from "./api/session";
