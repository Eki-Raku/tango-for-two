import { create } from "zustand";
import { devtools } from "zustand/middleware";
import {
  chatApi,
  type HistoryMessage,
} from "~/lib/api";
import { errorUserMessage } from "~/lib/api-error";
import { currentAccountScopeKey } from "~/lib/account-scope";
import { getStoredAuthTokens } from "~/lib/auth-tokens";
import { isPresetRoleId, loadPresetChatHistory } from "~/lib/preset-chat";
import { getRuntimeConfig } from "~/lib/runtime-config";
import { resolvePageLoadStart } from "./pageLoadState";
import {
  getCacheKey,
  indexLocalSends,
  mapHistoryToMessages,
  mergeFreshHistoryWithConcurrentMessages,
  sameProactiveFeedbackCapabilities,
  sortChatTranscript,
} from "./chat/historyMapping";
import {
  makeAvailablePresence,
} from "./chat/presenceParsing";
import {
  bumpConversationViewGeneration,
  captureConversationView,
  conversationViewIsCurrent,
  resolveRequestChapterId,
} from "./chat/realtimeScopes";
import { useAuthStore } from "./authStore";
import { installChatSessionBoundaryListener } from "./chat/sessionBoundaryListener";
import { chatStoreRuntime as rt } from "./chat/chatStoreRuntime";
import {
  captureCurrentChatRequestSession,
  chatSessionIsCurrent,
} from "./chat/chatStoreSession";
import { createChatRealtimeActions, emptyChatSession } from "./chat/chatStoreRealtimeActions";
import { createChatScopeActions } from "./chat/chatStoreScopeActions";
import { createChatEventActions } from "./chat/chatStoreEventActions";
import { createChatRetryActions } from "./chat/chatStoreRetryActions";
import { createChatSendActions } from "./chat/chatStoreSendActions";

export type { RolePresence, RolePresenceKind } from "./chat/presenceParsing";
import type {
  ChatState,
  Message,
} from "./chat/chatStoreTypes";
export type {
  ChatState,
  ConversationScope,
  EventPoolMessageMetadata,
  HistoryLoadResult,
  HumanizedInputTypingEvent,
  HumanizedReplyFailedEvent,
  HumanizedReplyPartEvent,
  HumanizedReplySilencedEvent,
  HumanizedReplyStoppedEvent,
  HumanizedReplyTypingEvent,
  Message,
  MessageDeliveryState,
  MessageMetadata,
  ProactiveMessageEvent,
  SendMessageResult,
  UnreadSummaryHydrationToken,
} from "./chat/chatStoreTypes";


export const useChatStore = create<ChatState>()(
  devtools(
    (set, get) => ({
      ...emptyChatSession(),
      pageSize: 20,

      ...createChatRealtimeActions(set, get),
      ...createChatScopeActions(set, get),

      // 加载历史记录
      loadHistory: async (roleId: number, beforeId?: number, chapterId?: number) => {
        const runtime = getRuntimeConfig();
        const accountId = String(useAuthStore.getState().user?.user_id || "");
        const sessionId = getStoredAuthTokens().sessionId;
        const currentScopeKey = currentAccountScopeKey(runtime.backendPath, accountId);
        if (currentScopeKey && currentScopeKey !== rt.activeRealtimeScopeKey) {
          get().setRealtimeEventScope(runtime.backendPath, accountId, sessionId);
        }
        const requestScopeKey = rt.activeRealtimeScopeKey;
        if (!requestScopeKey) return { status: "superseded" };
        const requestSession = captureCurrentChatRequestSession();
        if (!requestSession || requestSession.scopeKey !== requestScopeKey) {
          return { status: "superseded" };
        }
        if (!beforeId) {
          rt.historyWriteGeneration += 1;
        }
        const requestHistoryGeneration = rt.historyWriteGeneration;
        const initialState = get();
        const resolvedChapterId = resolveRequestChapterId(initialState, Number(roleId), chapterId);
        const cacheKey = getCacheKey(roleId, beforeId, resolvedChapterId, requestScopeKey);
        const switchingRole = !beforeId
          && initialState.loadedRoleId !== null
          && initialState.loadedRoleId !== roleId;
        const switchingChapter = !beforeId
          && initialState.loadedChapterId !== null
          && initialState.loadedChapterId !== (resolvedChapterId ?? null);
        if (switchingRole || switchingChapter) {
          bumpConversationViewGeneration();
          rt.unreadStateRevision += 1;
          rt.seenEventIds.clear();
          rt.seenTypingEventIds.clear();
        }
        const requestView = captureConversationView(initialState, Number(roleId), resolvedChapterId);

        if (isPresetRoleId(roleId)) {
          if (!chatSessionIsCurrent(requestScopeKey)) return { status: "superseded" };
          const history = loadPresetChatHistory(roleId);
          const messages = mapHistoryToMessages(history);
          rt.cacheManager.set(cacheKey, messages);
          set({
            messages,
            hasMore: false,
            historyPageBeforeId: null,
            isBooting: false,
            loadedRoleId: roleId,
            requestedRoleId: roleId,
            loadedChapterId: resolvedChapterId ?? null,
            requestedChapterId: resolvedChapterId ?? null,
            refreshing: false,
            isLoadingMore: false,
            error: null,
            rolePresence: makeAvailablePresence(),
          });
          return { status: "fresh_success", latestHistoryId: 0 };
        }
        
        const cached = !beforeId ? rt.cacheManager.get<Message[]>(cacheKey) : undefined;
        if (cached && (switchingRole || switchingChapter || initialState.messages.length === 0)) {
          set({ 
            messages: cached,
            hasMore: cached.length >= get().pageSize,
            isBooting: false,
            loadedRoleId: roleId,
            requestedRoleId: roleId,
            loadedChapterId: resolvedChapterId ?? null,
            requestedChapterId: resolvedChapterId ?? null,
          });
        }

        // 请求去重
        const controller = rt.deduplicator.create(cacheKey);

        if (beforeId) {
          set({ isLoadingMore: true, error: null });
        } else {
          const loadStart = resolvePageLoadStart(get().loadedRoleId, roleId);
          const hasInitialData = Boolean(cached) || (
            !switchingChapter && loadStart.refreshing && get().messages.length > 0
          );
          set({
            requestedRoleId: roleId,
            requestedChapterId: resolvedChapterId ?? null,
            isBooting: !hasInitialData,
            refreshing: hasInitialData,
            isLoadingMore: false,
            error: null,
            ...(hasInitialData ? {} : { messages: [], historyPageBeforeId: null }),
            ...(switchingRole || switchingChapter ? {
              rolePresence: makeAvailablePresence(),
              isAwaitingHumanizedReply: false,
              pendingReplyJobIds: [],
              typingJobIds: [],
            } : {}),
          });
        }
        const requestBaselineIds = new Set(get().messages.map((message) => message.id));

        try {
          const history = await chatApi.fetchHistory(
            roleId,
            beforeId,
            undefined,
            resolvedChapterId,
            undefined,
            20,
            { expectedSessionId: requestSession.sessionId, signal: controller.signal },
          );
          
          if (controller.signal.aborted) return { status: "superseded" };
          if (!chatSessionIsCurrent(requestScopeKey)) return { status: "superseded" };
          if (requestHistoryGeneration !== rt.historyWriteGeneration) return { status: "superseded" };
          if (!conversationViewIsCurrent(get(), requestView)) return { status: "superseded" };
          if (!beforeId && (get().requestedRoleId !== roleId || get().requestedChapterId !== (resolvedChapterId ?? null))) return { status: "superseded" };

          // 发送回执尚未回来时，历史可能已经包含同一条落库消息。
          // 等回执建立精确身份后再应用下一次刷新，避免按正文猜测去重。
          if (!beforeId && get().isSending) {
            set({ refreshing: false, isBooting: false });
            return { status: "superseded" };
          }
          const newMessages = mapHistoryToMessages(history).filter((message) => !rt.supersededRetryMessageIds.has(message.id));
          const stateBeforeApply = get();
          const currentIds = beforeId ? new Set(stateBeforeApply.messages.map((message) => message.id)) : null;
          const appliedMessages = beforeId
            ? sortChatTranscript([
                ...newMessages.filter((message) => !currentIds?.has(message.id)), ...stateBeforeApply.messages,
              ])
            : mergeFreshHistoryWithConcurrentMessages(
                newMessages,
                requestBaselineIds,
                stateBeforeApply.messages,
              );
          const latestHistoryId = beforeId ? 0 : history.reduce((latest, item) => {
            const id = Number(item.id);
            return Number.isSafeInteger(id) && id > latest ? id : latest;
          }, 0);
          if (!beforeId) rt.reconciledHistory = { generation: requestHistoryGeneration, latestId: latestHistoryId };

          rt.cacheManager.set(cacheKey, appliedMessages);
          set((state) => ({
            ...(beforeId || resolvedChapterId === undefined ? {} : (() => {
              const currentScope = state.conversationScopeByRoleId[Number(roleId)];
              const sameChapter = currentScope?.chapterId === resolvedChapterId;
              return {
                conversationScopeByRoleId: {
                  ...state.conversationScopeByRoleId,
                  [Number(roleId)]: {
                    chapterId: resolvedChapterId,
                    lineageId: sameChapter ? currentScope?.lineageId ?? null : null,
                    latestHistoryId: Math.max(
                      sameChapter ? currentScope?.latestHistoryId || 0 : 0,
                      latestHistoryId,
                    ),
                  },
                },
              };
            })()),
            messages: appliedMessages,
            hasMore: history.length >= get().pageSize,
            historyPageBeforeId: history[0]?.id ?? null,
            isBooting: false,
            loadedRoleId: beforeId ? state.loadedRoleId : roleId,
            loadedChapterId: beforeId ? state.loadedChapterId : (resolvedChapterId ?? null),
            requestedRoleId: beforeId ? state.requestedRoleId : roleId,
            refreshing: false,
            isLoadingMore: false,
          }));
          return { status: "fresh_success", latestHistoryId };
        } catch (err) {
          if (controller.signal.aborted) return { status: "superseded" };
          if (!chatSessionIsCurrent(requestScopeKey)) return { status: "superseded" };
          if (requestHistoryGeneration !== rt.historyWriteGeneration) return { status: "superseded" };
          if (!conversationViewIsCurrent(get(), requestView)) return { status: "superseded" };
          if (!beforeId && (get().requestedRoleId !== roleId || get().requestedChapterId !== (resolvedChapterId ?? null))) return { status: "superseded" };
          
          set({
            error: {
              message: errorUserMessage(err, "历史记录加载失败"),
              timestamp: Date.now(),
            },
            isBooting: false,
            refreshing: false,
            isLoadingMore: false,
          });
          return { status: cached && !beforeId ? "cache_only" : "failed" };
        } finally {
          rt.deduplicator.release(cacheKey, controller);
        }
      },

      // 加载更多历史
      loadMore: async (roleId: number, chapterId?: number) => {
        const stateAtStart = get();
        const { messages, isLoadingMore, hasMore } = stateAtStart;

        if (isPresetRoleId(roleId)) return;
        const resolvedChapterId = resolveRequestChapterId(stateAtStart, Number(roleId), chapterId);
        if (!conversationViewIsCurrent(
          stateAtStart,
          captureConversationView(stateAtStart, Number(roleId), resolvedChapterId),
        )) return;
        
        if (stateAtStart.refreshing || isLoadingMore || !hasMore || messages.length === 0) return;

        const beforeId = selectHistoryBeforeId(stateAtStart);
        if (!beforeId) return;

        await get().loadHistory(roleId, beforeId, resolvedChapterId);
      },

      ...createChatSendActions(set, get),
      ...createChatEventActions(set, get),

      // 断线重连和回到前台时增量补读漏掉的持久消息，按 ID 去重并保留已加载的旧对话。
      reconcileHistory: async (roleId: number, chapterId?: number) => {
        if (isPresetRoleId(roleId)) return;
        const requestSession = captureCurrentChatRequestSession();
        if (!requestSession) return;
        const requestScopeKey = requestSession.scopeKey;

        const initialState = get();
        const resolvedChapterId = resolveRequestChapterId(initialState, Number(roleId), chapterId);
        const requestView = captureConversationView(initialState, Number(roleId), resolvedChapterId);
        if (!conversationViewIsCurrent(initialState, requestView)) return;
        const requestedGeneration = rt.historyWriteGeneration;
        try {
          const latestVisibleMessageId = get().messages.reduce((cursor, message) => {
            if (!/^\d+$/.test(message.id)) return cursor;
            if (resolvedChapterId != null && message.chapterId != null && message.chapterId !== resolvedChapterId) {
              return cursor;
            }
            return Math.max(cursor, Number(message.id));
          }, 0);
          const history: HistoryMessage[] = [];
          // Re-fetch the current tail row as a one-record overlap. Durable
          // delivery metadata (notably a failed humanized reply job) is
          // attached to the existing user history row, so starting strictly
          // after its id can never observe that terminal-state transition.
          const lastUnreadOwn = [...get().messages].reverse().find((message) => message.role === "user" && !message.roleReadAt && /^\d+$/.test(message.id) && (resolvedChapterId == null || message.chapterId == null || message.chapterId === resolvedChapterId));
          // A newer live event can arrive past a missed part. Only a history
          // read confirms that the intervening IDs have been checked.
          const reconciled = rt.reconciledHistory?.generation === requestedGeneration
            ? rt.reconciledHistory.latestId
            : latestVisibleMessageId;
          let cursor = Math.max(Math.min(reconciled, latestVisibleMessageId,
            Number(lastUnreadOwn?.id) || latestVisibleMessageId) - 1, 0);
          const pageSize = 100;

          // Fresh loading owns the latest window. Reconnect reconciliation is
          // incremental only: after_id=0 would scan from the oldest rows and
          // temporarily replace the visible window with a middle history page.
          if (latestVisibleMessageId === 0) {
            // A loaded empty chat can receive its first messages while the
            // client is suspended. Refresh its latest window on resume; an
            // initial load or optimistic send still owns the visible state.
            const loaded = initialState.loadedRoleId === roleId
              && initialState.loadedChapterId === (resolvedChapterId ?? null);
            const failedInitialRead = initialState.error && initialState.requestedRoleId === roleId
              && initialState.requestedChapterId === (resolvedChapterId ?? null);
            if ((loaded || failedInitialRead)
              && !initialState.isBooting && !initialState.refreshing && !initialState.isSending
              && conversationViewIsCurrent(get(), requestView)) {
              await get().loadHistory(roleId, undefined, resolvedChapterId);
            }
            return;
          }

          while (true) {
            const page = await chatApi.fetchHistory(
              roleId,
              undefined,
              undefined,
              resolvedChapterId,
              cursor,
              pageSize,
              { expectedSessionId: requestSession.sessionId },
            );
            history.push(...page);
            const nextCursor = page.reduce(
              (latest, item) => Math.max(latest, Number(item.id) || latest),
              cursor,
            );
            if (page.length < pageSize || nextCursor <= cursor) break;
            cursor = nextCursor;
          }
          if (!chatSessionIsCurrent(requestScopeKey)) return;
          if (requestedGeneration !== rt.historyWriteGeneration) return;
          const currentState = get();
          if (!conversationViewIsCurrent(currentState, requestView)) return;
          const currentRoleId = currentState.requestedRoleId ?? currentState.loadedRoleId;
          const currentChapterId = currentState.requestedChapterId ?? currentState.loadedChapterId;
          if (currentRoleId !== null && currentRoleId !== roleId) return;
          if (currentChapterId !== null && currentChapterId !== (resolvedChapterId ?? null)) return;
          rt.reconciledHistory = {
            generation: requestedGeneration,
            latestId: history.reduce((latest, item) => Math.max(latest, item.id),
              rt.reconciledHistory?.generation === requestedGeneration ? rt.reconciledHistory.latestId : reconciled),
          };
          const fetched = mapHistoryToMessages(history).filter((message) => !rt.supersededRetryMessageIds.has(message.id));
          const failedReplyJobIds = new Set(
            fetched
              .filter((message) => message.role === "user" && message.deliveryState === "failed" && typeof message.jobId === "number")
              .map((message) => message.jobId as number),
          );
          for (const failedId of failedReplyJobIds) {
            rt.terminalJobIds.add(String(failedId));
          }
          const assistantDeliveredJobIds = new Set(
            fetched
              .filter((message) => message.role === "assistant" && typeof message.jobId === "number")
              .map((message) => message.jobId as number),
          );

          set((state) => {
            const byId = new Map(state.messages.map((message) => [message.id, message]));
            const localSends = indexLocalSends(state.messages);
            let changed = false;
            for (const message of fetched) {
              const existing = byId.get(message.id);
              const local = message.clientOperationId ? localSends.get(message.clientOperationId) : undefined;
              if (local) {
                byId.delete(local.id);
                byId.set(message.id, { ...message, renderKey: local.renderKey });
                changed = true;
              } else if (!existing) {
                byId.set(message.id, message);
                changed = true;
              } else if (
                message.role === "user"
                && !existing.isOptimistic
                && (
                  existing.roleReadAt !== message.roleReadAt
                  || existing.deliveryState !== message.deliveryState
                  || existing.replyErrorCode !== message.replyErrorCode
                  || (message.jobId !== undefined && existing.jobId !== message.jobId)
                )
              ) {
                byId.set(message.id, {
                  ...existing,
                  roleReadAt: message.roleReadAt ?? existing.roleReadAt,
                  deliveryState: message.deliveryState,
                  replyErrorCode: message.replyErrorCode,
                  jobId: message.jobId ?? existing.jobId,
                });
                changed = true;
              } else if (
                message.role === "assistant"
                && !sameProactiveFeedbackCapabilities(
                  existing.metadata?.proactive_feedback,
                  message.metadata?.proactive_feedback,
                )
              ) {
                byId.set(message.id, {
                  ...existing,
                  metadata: {
                    ...(existing.metadata ?? {}),
                    proactive_feedback: message.metadata?.proactive_feedback,
                  },
                });
                changed = true;
              }
              if (existing && message.messageCursor !== undefined
                && (existing.messageCursor !== message.messageCursor || existing.messagePart !== message.messagePart)) {
                const merged = byId.get(message.id);
                if (merged) byId.set(message.id, {
                  ...merged, messageCursor: message.messageCursor, messagePart: message.messagePart,
                });
                changed = true;
              }
              // 已落库的 assistant 段登记进去重表，避免补拉后 SSE 再送同段重复
              if (message.role === "assistant") rt.seenEventIds.add(message.id);
            }
            const pendingReplyJobIds = state.pendingReplyJobIds.filter(
              (jobId) => !failedReplyJobIds.has(jobId),
            );
            const typingJobIds = state.typingJobIds.filter(
              (jobId) => !failedReplyJobIds.has(jobId) && !assistantDeliveredJobIds.has(jobId),
            );
            const resolvedReplyState = pendingReplyJobIds.length !== state.pendingReplyJobIds.length
              || typingJobIds.length !== state.typingJobIds.length;
            if (!changed && !resolvedReplyState) return {} as Partial<ChatState>;

            const next: Partial<ChatState> = {};
            if (changed) {
              const merged = sortChatTranscript(Array.from(byId.values()));
              rt.cacheManager.set(
                getCacheKey(roleId, undefined, resolvedChapterId, requestScopeKey),
                merged,
              );
              next.messages = merged;
            }
            if (resolvedReplyState) {
              next.pendingReplyJobIds = pendingReplyJobIds;
              next.typingJobIds = typingJobIds;
              next.isAwaitingHumanizedReply = pendingReplyJobIds.length > 0;
            }
            return next;
          });
        } catch {
          // 补拉失败：保持现状，下次 reconnect / visibility 再试
        }
      },

      // 清除消息
      clearMessages: () => {
        rt.historyWriteGeneration += 1;
        bumpConversationViewGeneration();
        rt.supersededRetryMessageIds.clear();
        rt.seenEventIds.clear();
        rt.seenTypingEventIds.clear();
        set({
          messages: [],
          hasMore: true,
          historyPageBeforeId: null,
          loadedRoleId: null,
          requestedRoleId: null,
          loadedChapterId: null,
          requestedChapterId: null,
          refreshing: false,
          isBooting: false,
          isAwaitingHumanizedReply: false,
          pendingReplyJobIds: [],
          typingJobIds: [],
          rolePresence: makeAvailablePresence(),
          inputTypingByScope: {},
        });
        rt.cacheManager.invalidate(/^chat:/);
      },

      // 清除错误
      clearError: () => set({ error: null }),

      ...createChatRetryActions(set, get),
    }),
    { name: "chat-store" }
  )
);

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  installChatSessionBoundaryListener(window, () => {
    useChatStore.getState().clearRealtimeScope();
  });
}

export const selectMessages = (state: ChatState) => state.messages;
// A late backfill can sort ahead of the oldest row reached by regular paging.
export const selectHistoryBeforeId = (state: ChatState) =>
  state.historyPageBeforeId ?? Number(state.messages[0]?.id);
export const selectIsSending = (state: ChatState) => state.isSending;
export const selectIsAwaitingHumanizedReply = (state: ChatState) => state.isAwaitingHumanizedReply;
export const selectPendingReplyJobIds = (state: ChatState) => state.pendingReplyJobIds;
export const selectIsRoleTyping = (state: ChatState) => state.typingJobIds.length > 0;
export const selectRolePresence = (state: ChatState) => state.rolePresence;
export const selectIsBooting = (state: ChatState) => state.isBooting;
export const selectChatRefreshing = (state: ChatState) => state.refreshing;
export const selectHasMore = (state: ChatState) => state.hasMore;
export const selectChatError = (state: ChatState) => state.error;
