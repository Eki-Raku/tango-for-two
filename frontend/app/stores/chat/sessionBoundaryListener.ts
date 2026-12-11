import { AUTH_SESSION_CHANGED_EVENT } from "~/lib/auth-tokens";

type ChatSessionBoundaryListenerState = {
  clear: () => void;
  listener: EventListener;
};

const CHAT_SESSION_BOUNDARY_LISTENER = Symbol.for("game.chat.session-boundary-listener");

type ChatSessionBoundaryTarget = EventTarget & {
  [CHAT_SESSION_BOUNDARY_LISTENER]?: ChatSessionBoundaryListenerState;
};

/** Keep one process-wide listener while allowing HMR to replace its callback. */
export function installChatSessionBoundaryListener(
  target: EventTarget,
  clear: () => void,
): void {
  const guardedTarget = target as ChatSessionBoundaryTarget;
  const installed = guardedTarget[CHAT_SESSION_BOUNDARY_LISTENER];
  if (installed) {
    installed.clear = clear;
    return;
  }

  const state: ChatSessionBoundaryListenerState = {
    clear,
    listener: () => state.clear(),
  };
  guardedTarget[CHAT_SESSION_BOUNDARY_LISTENER] = state;
  target.addEventListener(AUTH_SESSION_CHANGED_EVENT, state.listener);
}
