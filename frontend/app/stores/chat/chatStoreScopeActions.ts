/**
 * 会话作用域与活动表达恢复动作
 * ------------------------------------------------------------------
 * - resetConversationScope：作用域变化后原子切换到目标 chapter，
 *   覆盖历史、读游标、发送/停止与实时过滤所依赖的持久作用域；
 * - hydrateActiveReply：从持久任务事实恢复当前作用域仍在进行的表达身份，
 *   使刷新/重连后仍保留绑定该 job 的停止与发送补充入口。
 *
 * 两者都不复活终态任务，也不把旧世界的任务挂到新世界。
 */
import { businessNow } from "~/lib/business-clock";
import { chatApi } from "~/lib/api";
import { isPresetRoleId } from "~/lib/preset-chat";
import { makeAvailablePresence, makeTypingPresence, coerceEpochSeconds, formatPresenceUntil } from "./presenceParsing";
import {
  bumpConversationViewGeneration,
  captureConversationView,
  conversationViewIsCurrent,
} from "./realtimeScopes";
import { chatStoreRuntime as rt } from "./chatStoreRuntime";
import { captureCurrentChatRequestSession, chatSessionIsCurrent } from "./chatStoreSession";
import type { ChatState, ChatStoreGet, ChatStoreSet } from "./chatStoreTypes";

/** 解析安全正整数；非法值返回 null。 */
function positiveSafeInteger(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function createChatScopeActions(set: ChatStoreSet, get: ChatStoreGet) {
  return {
    // 看门狗只标记延迟；经过的时间不能证明任务已失败或结束。
    resolveStuckAwaiting: () => {
      set((state) => {
        if (!state.isAwaitingHumanizedReply && state.pendingReplyJobIds.length === 0 && state.typingJobIds.length === 0) {
          return {} as Partial<ChatState>;
        }
        return { typingJobIds: [], rolePresence: {
          kind: "delayed", label: "回复还在等待确认",
          detail: "暂时没有收到回复结果，可以停止等待或稍后查看",
          source: "fallback", updatedAt: Date.now(),
        } };
      });
    },

    // 世界切换成功：目标 chapter 立即成为该角色的持久作用域，旧消息/旧缓存/旧请求全部失效。
    resetConversationScope: (roleId: number, chapterId: number, lineageId?: string | null) => {
      const normalizedRoleId = positiveSafeInteger(roleId);
      const normalizedChapterId = positiveSafeInteger(chapterId);
      if (normalizedRoleId === null || normalizedChapterId === null) return;
      rt.historyWriteGeneration += 1;
      bumpConversationViewGeneration();
      rt.unreadStateRevision += 1;
      rt.latestUnreadSummaryRequestGeneration = ++rt.unreadSummaryRequestGeneration;
      rt.latestReadCursorGenerationByRole.delete(normalizedRoleId);
      rt.latestActiveReplyGenerationByRole.delete(normalizedRoleId);
      rt.supersededRetryMessageIds.clear();
      rt.seenEventIds.clear();
      rt.seenTypingEventIds.clear();
      set((state) => ({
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
        // 关键：不只清消息数组，还把目标世界写进持久作用域，避免请求回退到旧 chapter。
        conversationScopeByRoleId: {
          ...state.conversationScopeByRoleId,
          [normalizedRoleId]: {
            chapterId: normalizedChapterId,
            lineageId: String(lineageId || "").trim() || null,
            latestHistoryId: 0,
          },
        },
      }));
      rt.latestConfirmedJobByRole.delete(normalizedRoleId);
      rt.cacheManager.invalidate(/^chat:/);
    },

    // 刷新/重连恢复：从持久任务事实恢复当前作用域正在进行的表达身份；
    // 权威 idle 收敛基线等待态，终态事件与终态任务不被迟到响应复活。
    hydrateActiveReply: async (roleId: number, chapterId?: number) => {
      const normalizedRoleId = positiveSafeInteger(roleId);
      if (normalizedRoleId === null || isPresetRoleId(normalizedRoleId)) return;
      const requestSession = captureCurrentChatRequestSession();
      if (!requestSession) return;
      const stateAtStart = get();
      const requestView = captureConversationView(stateAtStart, normalizedRoleId, chapterId);
      if (requestView.chapterId === null) return;
      if (!conversationViewIsCurrent(stateAtStart, requestView)) return;

      const requestGeneration = (rt.latestActiveReplyGenerationByRole.get(normalizedRoleId) || 0) + 1;
      rt.latestActiveReplyGenerationByRole.set(normalizedRoleId, requestGeneration);
      const baselinePendingJobIds = new Set(stateAtStart.pendingReplyJobIds);
      const baselineTypingJobIds = new Set(stateAtStart.typingJobIds);
      const baselineConfirmedJobId = rt.latestConfirmedJobByRole.get(normalizedRoleId);

      let ack;
      try {
        ack = await chatApi.fetchActiveReply({
          roleId: normalizedRoleId,
          chapterId: requestView.chapterId,
          expectedSessionId: requestSession.sessionId,
        });
      } catch {
        // 恢复是增强项：读取失败保留现状，由 SSE 终态与看门狗继续收敛。
        return;
      }
      if (!chatSessionIsCurrent(requestSession.scopeKey)) return;
      if (rt.latestActiveReplyGenerationByRole.get(normalizedRoleId) !== requestGeneration) return;

      set((state) => {
        if (!conversationViewIsCurrent(state, requestView)) return {};
        const liveScope = state.conversationScopeByRoleId[normalizedRoleId];
        // 只认同当前章节与（双方都已知时）同世界的活动表达。
        if (
          ack?.chapter_id != null
          && liveScope?.chapterId != null
          && Number(ack.chapter_id) !== Number(liveScope.chapterId)
        ) return {};
        if (ack?.lineage_id && liveScope?.lineageId && ack.lineage_id !== liveScope.lineageId) return {};

        const jobId = positiveSafeInteger(ack?.job_id);
        const isIdle = ack?.phase === "idle" && ack.job_id === null;
        // 空响应或缺少活动任务身份不能证明 idle，继续保留未知任务。
        if (!isIdle && (jobId === null || !["queued", "pending", "running", "delivering"].includes(ack?.phase))) return {};

        if (isIdle) {
          // 权威 idle：只收敛请求发起时的基线等待身份，保留请求期间新确认的表达
          const nextPending = state.pendingReplyJobIds.filter((id) => !baselinePendingJobIds.has(id));
          const nextTyping = state.typingJobIds.filter((id) => !baselineTypingJobIds.has(id));
          const changed = nextPending.length !== state.pendingReplyJobIds.length
            || nextTyping.length !== state.typingJobIds.length;
          if (!changed) return {};
          return {
            pendingReplyJobIds: nextPending,
            typingJobIds: nextTyping,
            isAwaitingHumanizedReply: nextPending.length > 0,
            ...(nextPending.length === 0 && ["typing", "delayed"].includes(state.rolePresence.kind)
              ? { rolePresence: makeAvailablePresence() }
              : {}),
          };
        }

        // 已经收到终态（stopped/failed/silenced/completed）的任务绝不复活
        if (rt.terminalJobIds.has(String(jobId))) {
          const nextPending = state.pendingReplyJobIds.filter((id) => id !== jobId);
          const nextTyping = state.typingJobIds.filter((id) => id !== jobId);
          return {
            pendingReplyJobIds: nextPending,
            typingJobIds: nextTyping,
            isAwaitingHumanizedReply: nextPending.length > 0,
          };
        }

        // 检查请求在飞期间是否已确认更新的表达身份（如新 job B）
        const preservedNewJobs = state.pendingReplyJobIds.filter((id) => !baselinePendingJobIds.has(id));
        const preservedNewTypingJobs = state.typingJobIds.filter((id) => !baselineTypingJobIds.has(id));
        const latestConfirmedJobId = rt.latestConfirmedJobByRole.get(normalizedRoleId);
        const hasNewerConfirmedJob = preservedNewJobs.some((id) => id !== jobId)
          || preservedNewTypingJobs.some((id) => id !== jobId)
          || (latestConfirmedJobId !== undefined && latestConfirmedJobId !== baselineConfirmedJobId && latestConfirmedJobId !== jobId);

        if (hasNewerConfirmedJob) {
          // 请求在飞期间已确认更新的表达身份（如新 job B），较早请求返回的旧 active 快照不得覆盖或重排新表达
          return {};
        }

        // 恢复服务端确认仍在进行的表达，保留请求在飞时新确认的表达，清除同作用域已过期的旧基线
        const nextPending = Array.from(new Set([...preservedNewJobs, jobId]));
        const until = coerceEpochSeconds(ack.quiet_deferred_until) || coerceEpochSeconds(ack.generation_due_at);
        const nextTyping = ack.phase === "running"
          ? Array.from(new Set([...preservedNewTypingJobs, jobId]))
          : state.typingJobIds.filter(id => id === jobId);
        return {
          pendingReplyJobIds: nextPending,
          typingJobIds: nextTyping,
          isAwaitingHumanizedReply: true,
          ...(nextTyping.length > 0 ? { rolePresence: makeTypingPresence("status_api") }
            : state.rolePresence.kind === "typing" ? { rolePresence: makeAvailablePresence() } : {}),
          ...(nextTyping.length === 0 && until && until > businessNow() / 1000 + 45 ? {
            rolePresence: { ...state.rolePresence, until, detail: formatPresenceUntil(until) },
          } : {}),
        };
      });
    },
  };
}
