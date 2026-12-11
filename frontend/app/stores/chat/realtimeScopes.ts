import type { ChatState } from "~/stores/chatStore";
import { createAccountSessionKey } from "~/lib/account-scope";

export function realtimeScopeKey(backendPath: string, accountId: string, sessionId: string): string {
  return createAccountSessionKey({ backendPath, accountId, sessionId });
}

export function numericEventId(value: unknown): number | undefined {
  const numeric = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isSafeInteger(numeric) ? numeric : undefined;
}

/** 跨设备输入信号的作用域键：角色 / 章节 / 血脉，缺省段落用 0 与 "-" 占位。 */
export function inputTypingScopeKey(roleId: number, payloadChapterId: unknown, payloadLineageId: unknown): string {
  const chapterId = Number(payloadChapterId);
  const lineageId = typeof payloadLineageId === "string" ? payloadLineageId.trim() : "";
  const safeChapterId = Number.isSafeInteger(chapterId) && chapterId > 0 ? chapterId : 0;
  return `${Number(roleId)}:${safeChapterId}:${lineageId || "-"}`;
}

export function eventMatchesChapter(payloadChapterId: unknown, chapterId?: number): boolean {
  if (!chapterId || payloadChapterId == null) return true;
  return Number(payloadChapterId) === chapterId;
}

export function eventMatchesLiveScope(
  state: ChatState,
  roleId: number,
  payloadChapterId: unknown,
  payloadLineageId: unknown,
  chapterId?: number,
): boolean {
  if (chapterId === undefined) return eventMatchesChapter(payloadChapterId, chapterId);
  const scope = state.conversationScopeByRoleId[roleId];
  const lineageId = typeof payloadLineageId === "string" ? payloadLineageId.trim() : "";
  return Boolean(
    scope
    && lineageId
    && Number(payloadChapterId) === chapterId
    && scope.chapterId === chapterId
    && (!scope.lineageId || scope.lineageId === lineageId),
  );
}

export let conversationViewGeneration = 0;

export function bumpConversationViewGeneration(): void {
  conversationViewGeneration += 1;
}

export type ConversationViewSnapshot = {
  roleId: number;
  chapterId: number | null;
  scopeChapterId: number | null;
  generation: number;
};

export function resolveRequestChapterId(state: ChatState, roleId: number, chapterId?: number): number | undefined {
  if (chapterId !== undefined) return chapterId;
  return (state.requestedRoleId === roleId ? state.requestedChapterId : null)
    ?? (state.loadedRoleId === roleId ? state.loadedChapterId : null)
    ?? state.conversationScopeByRoleId[roleId]?.chapterId;
}

export function captureConversationView(state: ChatState, roleId: number, chapterId?: number): ConversationViewSnapshot {
  return {
    roleId,
    chapterId: resolveRequestChapterId(state, roleId, chapterId) ?? null,
    scopeChapterId: state.conversationScopeByRoleId[roleId]?.chapterId ?? null,
    generation: conversationViewGeneration,
  };
}

export function conversationViewIsCurrent(state: ChatState, view: ConversationViewSnapshot): boolean {
  if (view.generation !== conversationViewGeneration) return false;
  const currentRoleId = state.requestedRoleId ?? state.loadedRoleId;
  if (currentRoleId !== null && currentRoleId !== view.roleId) return false;
  if (view.chapterId === null) return true;
  const currentChapterId = resolveRequestChapterId(state, view.roleId) ?? null;
  // A fresh request owns its explicit requested/loaded chapter. A lingering
  // durable scope from the previous chapter must not veto its replacement.
  if (currentChapterId !== null && currentChapterId !== view.chapterId) return false;
  const liveScope = state.conversationScopeByRoleId[view.roleId];
  if (liveScope && liveScope.chapterId !== view.chapterId) {
    // The request was current when it began, then another view became live.
    // Never merge that older response back into the new scope.
    if (view.scopeChapterId === view.chapterId) return false;
    // Otherwise this request itself is replacing an already-stale scope.
    return currentChapterId === view.chapterId;
  }
  if (currentChapterId !== null) return currentChapterId === view.chapterId;
  return !liveScope || liveScope.chapterId === view.chapterId;
}
