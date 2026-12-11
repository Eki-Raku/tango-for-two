import { useChatSearchMode } from "~/components/chat/chatSearchMode";
import { triggerT2Foley, triggerT2Haptic } from "~/lib/sound-haptics";
/**
 * useChatReadCursor —— 已读游标推进与“新助手消息到达”收口 hook。
 *
 * 职责：
 * - 维护 pendingReadCursorRef（待推进的已读游标），并在页面可见且贴底时
 *   把它推进到服务端（`flushPendingReadCursor`）；
 * - 监听章节切换，刷新游标作用域并补推进；
 * - 拉取首屏历史后，把已确认的持久化游标并入待推进集合；
 * - 切后台/聚焦/恢复网络时补拉历史并推进游标；
 * - 监听助手消息到达，决定锚定底部还是累加“N 条新消息”提示。
 *
 * 边界：
 * - 只持有与“已读/新消息”直接相关的本地状态（pendingReadCursorRef）与副作用；
 * - 共享的滚动/消息状态与 ref 由主模块 Chat.tsx 提供（参数传入），不在本 hook 重复持有；
 * - 不负责发送、失败恢复、关系聚合等其它职责。
 *
 * 依赖方向：
 * - 依赖 leaf 工具 chatViewportBehavior / historyHydration 与 chatStore 动作；
 * - 被主模块 Chat.tsx 调用，反向引用主模块类型时用 import type。
 *
 * 自 Chat.tsx 顺序保真迁出：flushPendingReadCursor + 游标作用域 effect +
 * 首屏历史 effect + 可见性/重连补拉 effect + 新助手消息到达 effect。
 */
import {
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useChatStore } from "~/stores";
import type { Message } from "~/stores/chat/chatStoreTypes";
import { loadFreshHistoryUntilCurrent } from "./historyHydration";
import {
  mergePendingReadCursor,
  shouldFlushPendingReadCursor,
  shouldTreatAssistantMessageAsNew,
  type PendingReadCursor,
} from "./chatViewportBehavior";

type ReadScope = { roleId: number; chapterId: number | undefined };

/** useChatReadCursor 的参数：主模块持有的共享状态与回调。 */
type UseChatReadCursorArgs = {
  config: { roleId: number; remoteReady: boolean };
  conversationChapterId: number | undefined;
  messages: Message[];
  isBooting: boolean;
  isSending: boolean;
  activeReadScopeRef: MutableRefObject<ReadScope>;
  isAtBottomRef: MutableRefObject<boolean>;
  seenAssistantMessageIdsRef: MutableRefObject<Set<string>>;
  autoPlayInitializedRef: MutableRefObject<boolean>;
  latestAssistantHistoryIdRef: MutableRefObject<number>;
  freshHistoryRequestTokenRef: MutableRefObject<number>;
  requestedBeforeIdsRef: MutableRefObject<Set<number>>;
  setNewAssistantMessageCount: Dispatch<SetStateAction<number>>;
  setIsAtBottom: Dispatch<SetStateAction<boolean>>;
  scrollToBottom: (smooth?: boolean) => void;
};

/**
 * 收口“已读游标推进”与“新助手消息到达”相关副作用；
 * 返回 flushPendingReadCursor 供主模块在滚动/可见性回调中复用。
 */
export function useChatReadCursor(args: UseChatReadCursorArgs) {
  const {
    config,
    conversationChapterId,
    messages,
    isBooting,
    isSending,
    activeReadScopeRef,
    isAtBottomRef,
    seenAssistantMessageIdsRef,
    autoPlayInitializedRef,
    latestAssistantHistoryIdRef,
    freshHistoryRequestTokenRef,
    requestedBeforeIdsRef,
    setNewAssistantMessageCount,
    setIsAtBottom,
    scrollToBottom,
  } = args;

  const getConversationScope = useChatStore((state) => state.getConversationScope);
  const advanceReadCursorAfterFreshHistory = useChatStore(
    (state) => state.advanceReadCursorAfterFreshHistory,
  );
  const loadHistory = useChatStore((state) => state.loadHistory);
  const hydrateActiveReply = useChatStore((state) => state.hydrateActiveReply);
  const reconcileHistory = useChatStore((state) => state.reconcileHistory);
  const accountSessionKey = useChatStore(state => state.accountSessionKey);
  const unreadHistoryId = useChatStore(state => state.unreadByRoleId[config.roleId] > 0
    ? state.conversationScopeByRoleId[config.roleId]?.latestHistoryId ?? 0 : 0);
  const historyReady = useChatStore(state => state.loadedRoleId === config.roleId
    && state.loadedChapterId === (conversationChapterId ?? null) && !state.refreshing);

  const pendingReadCursorRef = useRef<PendingReadCursor | null>(null);
  const loadedHistoryScope = useRef("");
  const wasSending = useRef(false);
  const [announcement, setAnnouncement] = useState<{ messageId: string; count: number } | null>(null);

  const flushPendingReadCursor = useCallback(() => {
    if (useChatSearchMode.getState().active) return;
    const activeScope = activeReadScopeRef.current;
    const liveChapterId = getConversationScope(activeScope.roleId)?.chapterId || activeScope.chapterId;
    const liveScope = { ...activeScope, chapterId: liveChapterId };
    const pending = mergePendingReadCursor(pendingReadCursorRef.current, null, liveScope);
    pendingReadCursorRef.current = pending;
    const pageVisible = typeof document === "undefined" || document.visibilityState === "visible";
    if (!pending || !shouldFlushPendingReadCursor({ pageVisible, isAtBottom: isAtBottomRef.current })) return;
    const resolvedChapterId = pending.chapterId || liveChapterId;
    if (!resolvedChapterId) return;
    pendingReadCursorRef.current = null;
    void advanceReadCursorAfterFreshHistory(
      pending.roleId,
      resolvedChapterId,
      pending.latestHistoryId,
    ).catch(() => {
      const currentScope = activeReadScopeRef.current;
      const currentChapterId = getConversationScope(currentScope.roleId)?.chapterId || currentScope.chapterId;
      pendingReadCursorRef.current = mergePendingReadCursor(
        pendingReadCursorRef.current,
        pending,
        { ...currentScope, chapterId: currentChapterId },
      );
    });
  }, [activeReadScopeRef, advanceReadCursorAfterFreshHistory, getConversationScope, isAtBottomRef]);

  useEffect(() => {
    setAnnouncement(null);
    pendingReadCursorRef.current = mergePendingReadCursor(
      pendingReadCursorRef.current,
      null,
      activeReadScopeRef.current,
    );
    if (!conversationChapterId) return;
    flushPendingReadCursor();
  }, [accountSessionKey, activeReadScopeRef, config.roleId, conversationChapterId, flushPendingReadCursor]);

  useEffect(() => {
    const finishedSending = wasSending.current && !isSending;
    wasSending.current = isSending;
    if (!config.remoteReady || !config.roleId || isSending) return;
    const scopeKey = JSON.stringify([accountSessionKey, config.roleId, conversationChapterId]);
    if (loadedHistoryScope.current === scopeKey) {
      if (finishedSending) void reconcileHistory(config.roleId, conversationChapterId);
      return;
    }
    let cancelled = false;
    const requestToken = ++freshHistoryRequestTokenRef.current;
    requestedBeforeIdsRef.current.clear();
    pendingReadCursorRef.current = mergePendingReadCursor(
      pendingReadCursorRef.current,
      null,
      activeReadScopeRef.current,
    );
    setNewAssistantMessageCount(0);
    const roleId = config.roleId;
    const chapterId = conversationChapterId;
    void loadFreshHistoryUntilCurrent({
      load: () => loadHistory(roleId, undefined, chapterId),
      isCurrent: () => !cancelled && freshHistoryRequestTokenRef.current === requestToken,
    }).then((result) => {
      if (cancelled || freshHistoryRequestTokenRef.current !== requestToken) return;
      // 刷新后的等待/停止入口来自持久任务事实，不依赖刷新前丢失的实时信号。
      if (result.status === "fresh_success") {
        loadedHistoryScope.current = scopeKey;
        void hydrateActiveReply(roleId, chapterId);
      }
      // Only fresh server history proves the user has seen its persisted truth.
      // Cached, failed, and superseded loads must preserve unread for retry.
      if (result.status === "fresh_success" && result.latestHistoryId) {
        const activeScope = activeReadScopeRef.current;
        const liveChapterId = getConversationScope(activeScope.roleId)?.chapterId || activeScope.chapterId;
        pendingReadCursorRef.current = mergePendingReadCursor(
          pendingReadCursorRef.current,
          { roleId, chapterId, latestHistoryId: result.latestHistoryId },
          { ...activeScope, chapterId: liveChapterId },
        );
        flushPendingReadCursor();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [accountSessionKey, config.remoteReady, config.roleId, conversationChapterId, isSending,
    activeReadScopeRef, flushPendingReadCursor, freshHistoryRequestTokenRef, getConversationScope, hydrateActiveReply,
    loadHistory, reconcileHistory, requestedBeforeIdsRef, setNewAssistantMessageCount]);

  // 切后台/休眠/断网恢复时补拉历史：SSE 重连前仍可能有事件窗口，
  // 浏览器可见性、窗口聚焦、网络恢复都可能错过 SSE 推送（P1-C2）。
  useEffect(() => {
    if (!config.remoteReady || !config.roleId) return;
    let active = true;
    const roleId = config.roleId;
    const reconcile = () => {
      void reconcileHistory(roleId, conversationChapterId).then(() => {
        if (!active) return;
        // 重连/回到前台同样恢复仍在进行的表达等待态。
        void hydrateActiveReply(roleId, conversationChapterId);
        if (isAtBottomRef.current) requestAnimationFrame(() => {
          if (!active || !isAtBottomRef.current) return;
          scrollToBottom(false);
          flushPendingReadCursor();
        });
      });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        reconcile();
        flushPendingReadCursor();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", reconcile);
    window.addEventListener("online", reconcile);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", reconcile);
      window.removeEventListener("online", reconcile);
    };
  }, [accountSessionKey, config.remoteReady, config.roleId, conversationChapterId, flushPendingReadCursor,
    hydrateActiveReply, isAtBottomRef, reconcileHistory, scrollToBottom]);

  // A durable unread summary can be newer than the mounted transcript, for
  // example after a resume or a sync that overlapped the initial history read.
  useEffect(() => {
    if (!config.remoteReady || !historyReady || isSending || !unreadHistoryId
      || document.visibilityState !== "visible") return;
    const roleId = config.roleId;
    const chapterId = conversationChapterId;
    const displayed = messages.some(message => message.role === "assistant"
      && message.id === String(unreadHistoryId));
    if (!displayed) {
      void reconcileHistory(roleId, chapterId);
      return;
    }
    pendingReadCursorRef.current = mergePendingReadCursor(pendingReadCursorRef.current,
      { roleId, chapterId, latestHistoryId: unreadHistoryId }, activeReadScopeRef.current);
    flushPendingReadCursor();
  }, [accountSessionKey, activeReadScopeRef, config.remoteReady, config.roleId, conversationChapterId,
    flushPendingReadCursor, historyReady, isSending, messages, reconcileHistory, unreadHistoryId]);

  useEffect(() => {
    if (isBooting) return;
    const assistantMessages = messages.filter((message) => message.role === "assistant");
    if (!autoPlayInitializedRef.current) {
      assistantMessages.forEach((message) => seenAssistantMessageIdsRef.current.add(message.id));
      latestAssistantHistoryIdRef.current = assistantMessages.reduce((latest, message) => {
        const id = Number(message.id);
        return Number.isSafeInteger(id) && id > latest ? id : latest;
      }, 0);
      autoPlayInitializedRef.current = true;
      return;
    }
    const previousLatestHistoryId = latestAssistantHistoryIdRef.current;
    const lastSeenMessageIndex = assistantMessages.reduce(
      (latestIndex, message, index) => seenAssistantMessageIdsRef.current.has(message.id) ? index : latestIndex,
      -1,
    );
    const newlyDelivered = assistantMessages.filter((message, messageIndex) => {
      if (seenAssistantMessageIdsRef.current.has(message.id)) return false;
      return shouldTreatAssistantMessageAsNew({
        messageId: message.id,
        source: message.source,
        messageIndex,
        lastSeenMessageIndex,
        previousLatestHistoryId,
      });
    });
    assistantMessages.forEach((message) => seenAssistantMessageIdsRef.current.add(message.id));
    latestAssistantHistoryIdRef.current = assistantMessages.reduce((latest, message) => {
      const id = Number(message.id);
      return Number.isSafeInteger(id) && id > latest ? id : latest;
    }, previousLatestHistoryId);
    if (newlyDelivered.length > 0) {
      const latestPersistedDelivery = newlyDelivered.reduce<{
        historyId: number;
        chapterId: number | undefined;
      } | null>((latest, message) => {
        const historyId = Number(message.id);
        if (!Number.isSafeInteger(historyId) || historyId <= 0 || historyId <= (latest?.historyId || 0)) {
          return latest;
        }
        return {
          historyId,
          chapterId: message.chapterId || conversationChapterId,
        };
      }, null);
      if (latestPersistedDelivery) {
        const latestDeliveredHistoryId = latestPersistedDelivery.historyId;
        pendingReadCursorRef.current = mergePendingReadCursor(
          pendingReadCursorRef.current,
          {
            roleId: config.roleId,
            chapterId: latestPersistedDelivery.chapterId,
            latestHistoryId: latestDeliveredHistoryId,
          },
          activeReadScopeRef.current,
        );
      }
      const pageVisible = typeof document === "undefined" || document.visibilityState === "visible";
      const liveMessages = newlyDelivered.filter(message => message.receivedLive);
      const latestLiveMessage = liveMessages.at(-1);
      if (pageVisible && latestLiveMessage) {
        setAnnouncement({ messageId: latestLiveMessage.id, count: liveMessages.length });
        triggerT2Haptic("light");
        triggerT2Foley("paper");
      }
      if (shouldFlushPendingReadCursor({ pageVisible, isAtBottom: isAtBottomRef.current })) {
        requestAnimationFrame(() => {
          scrollToBottom(false);
          flushPendingReadCursor();
        });
      } else {
        if (!pageVisible) {
          isAtBottomRef.current = false;
          setIsAtBottom(false);
        }
        setNewAssistantMessageCount((count) => count + newlyDelivered.length);
      }
    }
  }, [
    activeReadScopeRef,
    autoPlayInitializedRef,
    config.roleId,
    conversationChapterId,
    flushPendingReadCursor,
    isAtBottomRef,
    isBooting,
    latestAssistantHistoryIdRef,
    messages,
    scrollToBottom,
    seenAssistantMessageIdsRef,
    setIsAtBottom,
    setNewAssistantMessageCount,
  ]);

  return { flushPendingReadCursor, announcement };
}
