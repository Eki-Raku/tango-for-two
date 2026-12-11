import { chatApi, type ConversationUnreadSummary } from "~/lib/api";
import { readConversationDrafts, scheduleConversationDraftWrite, writeConversationDrafts } from "./draftStorage";
import { makeAvailablePresence } from "./presenceParsing";
import { bumpConversationViewGeneration, conversationViewGeneration, realtimeScopeKey, resolveRequestChapterId } from "./realtimeScopes";
import { chatStoreRuntime as rt, createRealtimeDedupScope } from "./chatStoreRuntime";
import { captureCurrentChatRequestSession, chatSessionIsCurrent } from "./chatStoreSession";
import type { ChatState, ChatStoreGet, ChatStoreSet, ConversationScope, UnreadSummaryHydrationToken } from "./chatStoreTypes";

/** 进入新会话时重新创建列表和草稿容器，防止沿用上一账号的内容。 */
export function emptyChatSession() {
  return {
    messages: [],
    hasMore: true,
    historyPageBeforeId: null,
    accountSessionKey: "",
    isBooting: false,
    loadedRoleId: null,
    requestedRoleId: null,
    loadedChapterId: null,
    requestedChapterId: null,
    refreshing: false,
    isSending: false,
    isAwaitingHumanizedReply: false,
    isLoadingMore: false,
    error: null,
    pendingReplyJobIds: [],
    typingJobIds: [],
    rolePresence: makeAvailablePresence(),
    inputTypingByScope: {},
    unreadByRoleId: {},
    conversationScopeByRoleId: {},
    draftByConversationKey: {},
  };
}

export function createChatRealtimeActions(set: ChatStoreSet, get: ChatStoreGet) {
  return {
      setRealtimeEventScope: (backendPath: string, accountId: string, sessionId: string) => {
        const key = realtimeScopeKey(backendPath, accountId, sessionId);
        if (!key) {
          get().clearRealtimeScope();
          return;
        }
        if (key === rt.activeRealtimeScopeKey) return;
        get().clearRealtimeScope();
        rt.unreadStateRevision += 1;
        let scope = rt.realtimeDedupScopes.get(key);
        if (!scope) {
          scope = createRealtimeDedupScope();
          rt.realtimeDedupScopes.set(key, scope);
        }
        rt.activeRealtimeScopeKey = key;
        set({ accountSessionKey: key, draftByConversationKey: readConversationDrafts(key) });
        rt.seenEventIds = scope.events;
        rt.seenUnreadEventIds = scope.unread;
        rt.seenTypingEventIds = scope.typing;
        rt.terminalJobIds = scope.terminalJobs;
        // Keep a bounded number of account/backend scopes in this tab.
        while (rt.realtimeDedupScopes.size > 8) {
          const oldest = rt.realtimeDedupScopes.keys().next().value;
          if (oldest === undefined || oldest === rt.activeRealtimeScopeKey) break;
          rt.realtimeDedupScopes.delete(oldest);
        }
      },

      markRealtimeUnread: (
        roleId: number,
        eventId?: string,
        chapterId?: number,
        lineageId?: string | null,
        latestHistoryId?: number,
      ) => {
        const normalizedRoleId = Number(roleId);
        if (!Number.isSafeInteger(normalizedRoleId) || normalizedRoleId <= 0) return false;
        const scope = get().conversationScopeByRoleId[normalizedRoleId];
        // Events received before durable scope hydration may contribute an unread
        // count, but must never establish the active conversation's branch.
        const normalizedChapterId = Number(chapterId);
        const normalizedHistoryId = Number(latestHistoryId);
        if (chapterId && scope && scope.chapterId !== normalizedChapterId) return false;
        if (scope?.lineageId && (!lineageId || scope.lineageId !== String(lineageId))) return false;
        const hasHistoryIdentity = Number.isSafeInteger(normalizedChapterId)
          && normalizedChapterId > 0
          && Number.isSafeInteger(normalizedHistoryId)
          && normalizedHistoryId > 0;
        const stableUnreadFactId = hasHistoryIdentity
          ? `history:${normalizedRoleId}:${normalizedChapterId}:${normalizedHistoryId}`
          : `event:${normalizedRoleId}:${eventId || Date.now()}`;
        if (rt.seenUnreadEventIds.has(stableUnreadFactId)) return false;
        rt.seenUnreadEventIds.add(stableUnreadFactId);
        rt.unreadStateRevision += 1;
        set((state) => {
          const currentScope = state.conversationScopeByRoleId[normalizedRoleId];
          const canAdvanceKnownScope = Boolean(
            hasHistoryIdentity
            && currentScope
            && currentScope.chapterId === normalizedChapterId
            && (!currentScope.lineageId || !lineageId || currentScope.lineageId === String(lineageId)),
          );
          return {
            unreadByRoleId: {
              ...state.unreadByRoleId,
              [normalizedRoleId]: (state.unreadByRoleId[normalizedRoleId] || 0) + 1,
            },
            ...(canAdvanceKnownScope ? {
              conversationScopeByRoleId: {
                ...state.conversationScopeByRoleId,
                [normalizedRoleId]: {
                  chapterId: normalizedChapterId,
                  lineageId: lineageId ? String(lineageId) : currentScope?.lineageId ?? null,
                  latestHistoryId: Math.max(currentScope?.latestHistoryId || 0, normalizedHistoryId),
                },
              },
            } : {}),
          };
        });
        return true;
      },

      clearRealtimeUnread: (roleId: number) => {
        const normalizedRoleId = Number(roleId);
        if (!Number.isSafeInteger(normalizedRoleId) || normalizedRoleId <= 0) return;
        set((state) => {
          if (!state.unreadByRoleId[normalizedRoleId]) return {} as Partial<ChatState>;
          rt.unreadStateRevision += 1;
          const next = { ...state.unreadByRoleId };
          delete next[normalizedRoleId];
          return { unreadByRoleId: next };
        });
      },

      beginUnreadSummaryHydration: () => {
        const token = {
          requestGeneration: ++rt.unreadSummaryRequestGeneration,
          stateRevision: rt.unreadStateRevision,
          conversationViewGeneration,
        };
        rt.latestUnreadSummaryRequestGeneration = token.requestGeneration;
        return token;
      },

      hydrateUnreadSummary: (summary: ConversationUnreadSummary[], token?: UnreadSummaryHydrationToken) => {
        if (
          token
          && (
            token.requestGeneration !== rt.latestUnreadSummaryRequestGeneration
            || token.stateRevision !== rt.unreadStateRevision
            || (token.conversationViewGeneration !== undefined && token.conversationViewGeneration !== conversationViewGeneration)
          )
        ) return;
        const unread: Record<number, number> = {};
        const scopes: Record<number, ConversationScope> = {};
        const currentState = get();
        for (const item of summary) {
          const roleId = Number(item.role_id);
          const chapterId = Number(item.chapter_id);
          if (!Number.isSafeInteger(roleId) || roleId <= 0 || !Number.isSafeInteger(chapterId) || chapterId <= 0) continue;
          const nextScope = {
            chapterId,
            lineageId: item.lineage_id ? String(item.lineage_id) : null,
            latestHistoryId: Math.max(0, Number(item.latest_visible_history_id) || 0),
          };
          const currentScope = currentState.conversationScopeByRoleId[roleId];
          const currentTargetChapterId = resolveRequestChapterId(currentState, roleId);
          // 保护已确认的目标世界：旧摘要不能把目标 chapter 覆写为旧 chapter
          if (currentScope && currentTargetChapterId != null && currentTargetChapterId !== nextScope.chapterId) {
            unread[roleId] = currentState.unreadByRoleId[roleId] || 0;
            scopes[roleId] = currentScope;
            continue;
          }
          const staleForCurrentScope = Boolean(
            !token
            && currentScope
            && currentScope.chapterId === nextScope.chapterId
            && currentScope.lineageId === nextScope.lineageId
            && currentScope.latestHistoryId > nextScope.latestHistoryId,
          );
          if (staleForCurrentScope) {
            unread[roleId] = currentState.unreadByRoleId[roleId] || 0;
            scopes[roleId] = currentScope;
            continue;
          }
          unread[roleId] = Math.max(0, Number(item.unread_count) || 0);
          scopes[roleId] = nextScope;
        }
        set((state) => ({
          // 摘要是当前账号的完整快照；未返回的归档/删除角色不能留下旧计数。
          unreadByRoleId: unread,
          conversationScopeByRoleId: { ...state.conversationScopeByRoleId, ...scopes },
        }));
      },

      getConversationScope: (roleId: number) => get().conversationScopeByRoleId[Number(roleId)],

      adoptRealtimeConversationLineage: (
        roleId: number,
        chapterId: number,
        lineageId: string,
        latestHistoryId?: number,
      ) => {
        const normalizedRoleId = Number(roleId);
        const normalizedChapterId = Number(chapterId);
        const normalizedLineageId = String(lineageId || "").trim();
        const normalizedHistoryId = Number(latestHistoryId);
        if (
          !Number.isSafeInteger(normalizedRoleId)
          || normalizedRoleId <= 0
          || !Number.isSafeInteger(normalizedChapterId)
          || normalizedChapterId <= 0
          || !normalizedLineageId
        ) return false;
        let adopted = false;
        set((state) => {
          const currentScope = state.conversationScopeByRoleId[normalizedRoleId];
          if (
            !currentScope
            || currentScope.chapterId !== normalizedChapterId
            || currentScope.lineageId
          ) return {} as Partial<ChatState>;
          adopted = true;
          rt.unreadStateRevision += 1;
          return {
            conversationScopeByRoleId: {
              ...state.conversationScopeByRoleId,
              [normalizedRoleId]: {
                ...currentScope,
                lineageId: normalizedLineageId,
                latestHistoryId: Number.isSafeInteger(normalizedHistoryId) && normalizedHistoryId > 0
                  ? Math.max(currentScope.latestHistoryId, normalizedHistoryId)
                  : currentScope.latestHistoryId,
              },
            },
          };
        });
        return adopted;
      },

      advanceReadCursorAfterFreshHistory: async (roleId: number, chapterId: number | undefined, latestHistoryId: number) => {
        const requestSession = captureCurrentChatRequestSession();
        if (!requestSession) return;
        const normalizedRoleId = Number(roleId);
        const scope = get().conversationScopeByRoleId[normalizedRoleId];
        const resolvedChapterId = Number(chapterId || scope?.chapterId || 0);
        if (!resolvedChapterId || !latestHistoryId) return;
        const requestedLineageId = scope?.lineageId ?? null;
        rt.unreadStateRevision += 1;
        const unreadRevisionAtRequest = rt.unreadStateRevision;
        const requestGeneration = ++rt.readCursorRequestGeneration;
        rt.latestReadCursorGenerationByRole.set(normalizedRoleId, requestGeneration);
        let updated;
        try {
          updated = await chatApi.advanceReadCursor(
            normalizedRoleId,
            resolvedChapterId,
            latestHistoryId,
            undefined,
            { expectedSessionId: requestSession.sessionId },
          );
        } catch (error) {
          if (!chatSessionIsCurrent(requestSession.scopeKey)) return;
          throw error;
        }
        set((state) => {
          const currentScope = state.conversationScopeByRoleId[normalizedRoleId];
          const responseLineageId = updated.lineage_id ? String(updated.lineage_id) : null;
          const liveLineageId = currentScope?.lineageId ?? null;
          // Known local lineage must stay stable; an unknown local lineage may be
          // seeded from the durable read-cursor response for this chapter.
          const lineageDiverged = requestedLineageId
            ? liveLineageId !== requestedLineageId || responseLineageId !== requestedLineageId
            : Boolean(liveLineageId && responseLineageId !== liveLineageId);
          if (
            rt.latestReadCursorGenerationByRole.get(normalizedRoleId) !== requestGeneration
            || !chatSessionIsCurrent(requestSession.scopeKey)
            || rt.unreadStateRevision !== unreadRevisionAtRequest
            || Number(updated.chapter_id) !== resolvedChapterId
            || (currentScope != null && currentScope.chapterId !== resolvedChapterId)
            || lineageDiverged
            || (currentScope?.latestHistoryId || 0) > latestHistoryId
          ) {
            return {};
          }
          rt.unreadStateRevision += 1;
          return {
            unreadByRoleId: { ...state.unreadByRoleId, [normalizedRoleId]: 0 },
            conversationScopeByRoleId: {
              ...state.conversationScopeByRoleId,
              [normalizedRoleId]: {
                chapterId: resolvedChapterId,
                lineageId: responseLineageId ?? liveLineageId ?? requestedLineageId,
                latestHistoryId: Math.max(currentScope?.latestHistoryId || 0, latestHistoryId),
              },
            },
          };
        });
      },

      clearRealtimeScope: () => {
        writeConversationDrafts(rt.activeRealtimeScopeKey, {});
        rt.deduplicator.cancelAll();
        rt.cacheManager.clear();
        rt.realtimeDedupScopes.clear();
        rt.defaultRealtimeScope.events.clear();
        rt.defaultRealtimeScope.unread.clear();
        rt.defaultRealtimeScope.typing.clear();
        rt.defaultRealtimeScope.terminalJobs.clear();
        rt.realtimeDedupScopes.set("default", rt.defaultRealtimeScope);
        rt.activeRealtimeScopeKey = "";
        rt.seenEventIds = rt.defaultRealtimeScope.events;
        rt.seenUnreadEventIds = rt.defaultRealtimeScope.unread;
        rt.seenTypingEventIds = rt.defaultRealtimeScope.typing;
        rt.terminalJobIds = rt.defaultRealtimeScope.terminalJobs;
        rt.supersededRetryMessageIds.clear();
        bumpConversationViewGeneration();
        rt.historyWriteGeneration += 1;
        rt.unreadStateRevision += 1;
        rt.latestUnreadSummaryRequestGeneration = ++rt.unreadSummaryRequestGeneration;
        rt.latestReadCursorGenerationByRole.clear();
        rt.latestActiveReplyGenerationByRole.clear();
        rt.latestConfirmedJobByRole.clear();
        set(emptyChatSession());
      },

      setConversationDraft: (key: string, value: string) => {
        if (!key) return;
        set((state) => ({
          draftByConversationKey: value
            ? { ...state.draftByConversationKey, [key]: value }
            : Object.fromEntries(Object.entries(state.draftByConversationKey).filter(([entryKey]) => entryKey !== key)),
        }));
        scheduleConversationDraftWrite(rt.activeRealtimeScopeKey, get().draftByConversationKey);
      },

      clearConversationDraft: (key: string) => {
        if (!key) return;
        set((state) => ({
          draftByConversationKey: Object.fromEntries(
            Object.entries(state.draftByConversationKey).filter(([entryKey]) => entryKey !== key),
          ),
        }));
        writeConversationDrafts(rt.activeRealtimeScopeKey, get().draftByConversationKey);
      },

      migrateConversationDraft: (fromKey: string, toKey: string) => {
        if (!fromKey || !toKey || fromKey === toKey) return;
        set((state) => {
          const sourceDraft = state.draftByConversationKey[fromKey];
          if (!sourceDraft) return {};
          const next = { ...state.draftByConversationKey };
          if (!next[toKey]) next[toKey] = sourceDraft;
          delete next[fromKey];
          return { draftByConversationKey: next };
        });
        writeConversationDrafts(rt.activeRealtimeScopeKey, get().draftByConversationKey);
      },

  };
}
