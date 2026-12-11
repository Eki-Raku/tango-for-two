import { localGameReadsEnabled } from "~/lib/api/transport";
import { selectHistoryBeforeId } from "~/stores/chatStore";
import { useChatSearchMode } from "~/components/chat/chatSearchMode";
import { useSceneNavigate } from "~/components/transition/SceneCut";
import { triggerT2Foley, triggerT2Haptic } from "~/lib/sound-haptics";
import { useT2Notice } from "~/hooks/useT2Notice";
import { useQuotedReply } from "~/components/chat/useQuotedReply";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useLocation } from "react-router";
import { getStoredAuthTokens } from "~/lib/auth-tokens";
import { notificationScrollDecision, parseNotificationTarget } from "~/realtime/notificationTarget";
import { useDelayedBusy } from "~/components/loading/useDelayedBusy";
import { useAppConfig } from "~/hooks/useAppConfig";
import { useFeatureAvailability } from "~/features/feature-availability/useFeatureAvailability";
import {
  selectAuthUser,
  selectChatError,
  selectChatRefreshing,
  selectHasMore,
  selectIsAwaitingHumanizedReply,
  selectIsBooting,
  selectIsSending,
  selectMessages,
  selectPendingReplyJobIds,
  useAuthStore,
  useChatStore,
  useRoleStore,
} from "~/stores";
import {
  relationshipApi,
  type ChatImage,
  type RoleSticker,
} from "~/lib/api";
import { scheduleIdleTask } from "~/lib/idle-task";
import {
  buildRelationshipEmotionScopeKey,
  createRelationshipEmotionRequestGate,
  neutralRelationshipEmotion,
  type RelationshipEmotionState,
} from "~/lib/relationship-emotion-scope";
import { parseFailedMessageRecovery, type FailedMessageNotice } from "./failedMessageRecovery";
import { resolveSubmittedDraftOutcome } from "./chatDraftBehavior";
import { ChatPageView } from "./ChatView";
import { useChatPresentation } from "./useChatPresentation";
import { useChatRoleContext } from "./useChatRoleContext";
import { useChatReadCursor } from "./useChatReadCursor";
import { useChatFailedMessageRecovery } from "./useChatFailedMessageRecovery";
import { useChatStopTypingSignals } from "./useChatStopTypingSignals";
import { recallConversationScroll, rememberConversationScroll } from "./chatScrollMemory";
import { useChatProactiveFeedback } from "./useChatProactiveFeedback";
import { useChatReplyRecovery } from "./useChatReplyRecovery";
import { followInitialChatLayout } from "./initialChatLayout";

export function useChatPageController() {
  const config = useAppConfig();
  const features = useFeatureAvailability({
    backendPath: config.backendPath,
    enabled: config.remoteReady,
  });
  const location = useLocation();
  const navigate = useSceneNavigate();
  const recoveryIntent = parseFailedMessageRecovery(location.search);
  const user = useAuthStore(selectAuthUser);
  const displayTimezone = user?.display_timezone || user?.user_timezone || "Asia/Shanghai";
  const autoPlayInitializedRef = useRef(false);
  const seenAssistantMessageIdsRef = useRef(new Set<string>());

  const messages = useChatStore(selectMessages);
  const isSending = useChatStore(selectIsSending);
  const isAwaitingHumanizedReply = useChatStore(selectIsAwaitingHumanizedReply);
  const pendingReplyJobIds = useChatStore(selectPendingReplyJobIds);
  const loadedRoleId = useChatStore((state) => state.loadedRoleId);
  const activateRole = useRoleStore((state) => state.activateRole);

  const { lifeSnapshot, lifeSnapshotStatus, roleDetail } = useChatRoleContext({
    accountId: user?.user_id || "",
    backendPath: config.backendPath,
    remoteReady: config.remoteReady,
    roleId: config.roleId,
  });

  const isBooting = useChatStore(selectIsBooting);

  const isRefreshing = useChatStore(selectChatRefreshing);
  const hasUnread = useChatStore(state => (state.unreadByRoleId[config.roleId] ?? 0) > 0);
  const hasMore = useChatStore(selectHasMore);
  const error = useChatStore(selectChatError);
  const {
    loadMore,
    sendMessage,
    sendSticker,
    reconcileHistory,
    resolveStuckAwaiting,
    clearError,
    retryMessage,
    deleteFailedMessage,
    getConversationScope,
    setConversationDraft,
    clearConversationDraft,
    migrateConversationDraft,
  } = useChatStore.getState();
  const sendInFlightRef = useRef(false);
  const composerEditRevisionByConversationRef = useRef<Record<string, number>>({});
  const activeConversationDraftKey = user?.user_id && config.roleId
    ? `${user.user_id}:${config.roleId}:active`
    : "";
  const conversationEditScopeKey = user?.user_id && config.roleId
    ? `${user.user_id}:${config.roleId}`
    : "";
  const conversationChapterId = useChatStore(state => state.conversationScopeByRoleId[config.roleId]?.chapterId);
  const stopTypingSignals = useChatStopTypingSignals({
    roleId: config.roleId,
    chapterId: conversationChapterId,
  });
  const activeReadScopeRef = useRef({ roleId: config.roleId, chapterId: conversationChapterId });
  activeReadScopeRef.current = { roleId: config.roleId, chapterId: conversationChapterId };
  const conversationDraftKey = user?.user_id && config.roleId
    ? `${user.user_id}:${config.roleId}:${conversationChapterId || "active"}`
    : "";
  const conversationDraftKeyRef = useRef(conversationDraftKey);
  conversationDraftKeyRef.current = conversationDraftKey;
  const [pendingFailedMessage, setPendingFailedMessage] = useState<FailedMessageNotice | null>(null);
  const {
    pendingProactiveFeedback, setPendingProactiveFeedback, proactiveFeedbackState,
    setProactiveFeedbackState, handleProactiveFeedback,
  } = useChatProactiveFeedback(config.backendPath);
  const relationshipScopeKey = buildRelationshipEmotionScopeKey({
    remoteReady: config.remoteReady,
    backendPath: config.backendPath,
    accountId: user?.user_id,
    roleId: config.roleId,
  });
  const [emotionState, setEmotionState] = useState<RelationshipEmotionState>(
    neutralRelationshipEmotion(),
  );
  const endRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const loadingMoreRef = useRef(false);
  const requestedBeforeIdsRef = useRef<Set<number>>(new Set());
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [newAssistantMessageCount, setNewAssistantMessageCount] = useState(0);
  // 滚动位置用 ref 给事件回调读取，避免它进入 SSE effect 依赖
  // 而导致“一滚动就重连丢段”（P0-C1）。
  const isAtBottomRef = useRef(true);
  const restoredScrollScopeRef = useRef("");
  const freshHistoryRequestTokenRef = useRef(0);
  const latestAssistantHistoryIdRef = useRef(0);
  const showChatSkeleton = useDelayedBusy(isBooting);

  const scrollToBottom = useCallback((smooth = true) => {
    if (useChatSearchMode.getState().active) return;
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: smooth ? "smooth" : "auto",
    });
    isAtBottomRef.current = true;
    setIsAtBottom(true);
    setNewAssistantMessageCount(0);
  }, []);

  const { flushPendingReadCursor, announcement } = useChatReadCursor({
    config: { roleId: config.roleId, remoteReady: config.remoteReady },
    conversationChapterId,
    messages,
    isBooting, isSending,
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
  });

  useChatFailedMessageRecovery({
    location,
    recoveryIntent,
    config: { roleId: config.roleId, remoteReady: config.remoteReady, backendPath: config.backendPath },
    navigate,
    activateRole,
    isBooting,
    isRefreshing,
    loadedRoleId,
    messages,
    conversationChapterId,
    setPendingFailedMessage,
  });

  // Keep the same conversation position when visiting settings to change theme.
  useEffect(() => {
    if (useChatSearchMode.getState().active || isBooting || messages.length === 0 || restoredScrollScopeRef.current === conversationDraftKey) return;
    const remembered = recallConversationScroll(conversationDraftKey);
    let stopFollowing: (() => void) | undefined;
    const frame = requestAnimationFrame(() => {
      const container = scrollRef.current;
      if (!container) return;
      restoredScrollScopeRef.current = conversationDraftKey;
      if (remembered && !remembered.atBottom && !hasUnread) {
        container.scrollTop = Math.min(remembered.top, Math.max(0, container.scrollHeight - container.clientHeight));
        isAtBottomRef.current = false;
        setIsAtBottom(false);
      } else {
        scrollToBottom(false);
        stopFollowing = followInitialChatLayout(container, () => scrollToBottom(false));
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      stopFollowing?.();
    };
  }, [isBooting, conversationDraftKey, hasUnread, messages, scrollToBottom]);

  useEffect(() => () => {
    const container = scrollRef.current;
    if (container && !useChatSearchMode.getState().active) rememberConversationScroll(conversationDraftKey, container.scrollTop, isAtBottomRef.current);
  }, [conversationDraftKey]);

  useEffect(() => {
    const state = location.state as { nativeNotificationScrollTarget?: unknown; nativeNotificationSessionId?: string } | null;
    if (!state?.nativeNotificationScrollTarget) return;
    const target = parseNotificationTarget(state.nativeNotificationScrollTarget);
    const live = useChatStore.getState();
    const scope = live.getConversationScope(config.roleId);
    const decision = target ? notificationScrollDecision(target, {
      backendPath: config.backendPath, accountId: String(user?.user_id || ""),
      sessionMatches: state.nativeNotificationSessionId === getStoredAuthTokens().sessionId,
      roleId: config.roleId, loadedRoleId: live.loadedRoleId,
      pending: live.isBooting || live.refreshing,
      chapterId: scope?.chapterId, lineageId: scope?.lineageId,
    }) : "ignore";
    if (decision === "wait") return;
    const frame = requestAnimationFrame(() => {
      if (decision === "scroll") {
        useChatSearchMode.getState().close();
        restoredScrollScopeRef.current = conversationDraftKey;
        scrollToBottom(false);
        flushPendingReadCursor();
      }
      const { nativeNotificationScrollTarget: _, nativeNotificationSessionId: __, ...rest } = state;
      void navigate("/chat", { replace: true, state: rest });
    });
    return () => cancelAnimationFrame(frame);
  }, [location.state, config.backendPath, config.roleId, user?.user_id, loadedRoleId, isBooting,
    isRefreshing, conversationChapterId, conversationDraftKey, messages, navigate, scrollToBottom, flushPendingReadCursor]);

  // 拉取统一关系聚合状态
  useEffect(() => {
    if (isBooting) return;
    if (!relationshipScopeKey || !config.roleId) {
      setEmotionState(neutralRelationshipEmotion());
      return;
    }
    const roleId = config.roleId;
    const scopeKey = relationshipScopeKey;
    let cancelled = false;
    const requestGate = createRelationshipEmotionRequestGate();
    const cleanupFns: Array<() => void> = [];
    const cancelIdleTask = scheduleIdleTask(() => {
      const fetchRelationshipAggregate = async () => {
        const requestId = requestGate.begin();
        const fallback = neutralRelationshipEmotion(scopeKey);
        try {
          const aggregate = await relationshipApi.fetchAggregate(roleId, config.backendPath);
          if (cancelled || !requestGate.isLatest(requestId)) return;
          setEmotionState(aggregate
            ? { scopeKey, valence: aggregate.valence, trust: aggregate.trust }
            : fallback);
        } catch {
          if (!cancelled && requestGate.isLatest(requestId)) setEmotionState(fallback);
        }
      };
      void fetchRelationshipAggregate();
      const interval = setInterval(fetchRelationshipAggregate, 60000);
      cleanupFns.push(() => { cancelled = true; clearInterval(interval); });
    });
    return () => {
      cancelIdleTask();
      cleanupFns.forEach((fn) => fn());
    };
  }, [
    config.backendPath,
    config.remoteReady,
    config.roleId,
    relationshipScopeKey,
    user?.user_id,
    isBooting,
  ]);

  const handleLoadMore = async () => {
    if (loadingMoreRef.current || isRefreshing || !hasMore || messages.length === 0) return;
    const beforeId = selectHistoryBeforeId(useChatStore.getState());
    if (!beforeId || requestedBeforeIdsRef.current.has(beforeId)) return;
    loadingMoreRef.current = true;
    requestedBeforeIdsRef.current.add(beforeId);
    const container = scrollRef.current;
    const viewportTop = container?.getBoundingClientRect().top;
    const rows = container?.querySelectorAll<HTMLElement>("[data-message-id]");
    // Appending older rows can remove the date separator above the former first row.
    const anchor = rows && viewportTop !== undefined
      ? Array.from(rows).find(row => row.getBoundingClientRect().top >= viewportTop) ?? rows[0]
      : undefined;
    const anchorTop = anchor?.getBoundingClientRect().top;
    const roleIdAtLoad = config.roleId;
    const chapterIdAtLoad = conversationChapterId;
    try {
      await loadMore(roleIdAtLoad, chapterIdAtLoad);
      requestAnimationFrame(() => {
        const activeScope = activeReadScopeRef.current;
        if (activeScope.roleId !== roleIdAtLoad || activeScope.chapterId !== chapterIdAtLoad) return;
        if (container && scrollRef.current === container && anchor?.isConnected && anchorTop !== undefined) {
          container.scrollTop += anchor.getBoundingClientRect().top - anchorTop;
        }
      });
    } finally { loadingMoreRef.current = false; }
  };

  useChatReplyRecovery({
    isAwaitingHumanizedReply, pendingReplyJobIds, roleId: config.roleId,
    conversationChapterId, reconcileHistory, resolveStuckAwaiting,
  });

  const handleScroll = () => {
    const c = scrollRef.current;
    if (!c) return;
    const bottomGap = c.scrollHeight - c.scrollTop - c.clientHeight;
    const atBottom = bottomGap < 80;
    isAtBottomRef.current = atBottom;
    rememberConversationScroll(conversationDraftKey, c.scrollTop, atBottom);
    setIsAtBottom(atBottom);
    if (atBottom) {
      setNewAssistantMessageCount(0);
      flushPendingReadCursor();
    }
    if (c.scrollTop <= 72 && !isBooting && hasMore) void handleLoadMore();
  };

  const handleRevealNewMessages = () => {
    setNewAssistantMessageCount(0);
    scrollToBottom();
    flushPendingReadCursor();
  };

  const quotedReply = useQuotedReply(conversationDraftKey);
  const { notice: sendNotice, showError: showSendError, clearNotice: clearSendNotice } = useT2Notice();
  const sceneMode = roleDetail?.interaction_mode === "scene";
  const [composerKind, setComposerKind] = useState<{ key: string; type: "text" | "action" }>({ key: "", type: "text" });
  const composerMessageType = sceneMode && composerKind.key === conversationDraftKey ? composerKind.type : "text";
  const setComposerMessageType = (type: "text" | "action") => setComposerKind({ key: conversationDraftKey, type });
  useEffect(() => {
    setComposerKind({ key: conversationDraftKey, type: "text" });
  }, [conversationDraftKey, sceneMode]);

  const handleSend = async (
    submittedDraft: string,
    setComposerInput: (value: string) => void,
    inputRef: RefObject<string>,
    submittedActionDraft = "",
    setComposerActionInput?: (value: string) => void,
    actionInputRef?: RefObject<string>,
  ) => {
    const replyAtSend = quotedReply.quote;
    const actionText = sceneMode ? submittedActionDraft : "";
    const hasSpeech = Boolean(submittedDraft.trim());
    const hasAction = Boolean(actionText.trim());
    if (sendInFlightRef.current || (!hasSpeech && !hasAction) || isSending || !config.remoteReady || !config.roleId) return;
    sendInFlightRef.current = true;
    const roleIdAtSend = config.roleId;
    const chapterIdAtSend = conversationChapterId;
    const accountIdAtSend = user?.user_id;
    const draftKeyAtSend = conversationDraftKey;
    const editScopeKeyAtSend = accountIdAtSend ? `${accountIdAtSend}:${roleIdAtSend}` : draftKeyAtSend;
    const editRevisionAtSend = composerEditRevisionByConversationRef.current[editScopeKeyAtSend] || 0;
    if (hasSpeech) setComposerInput("");
    if (hasAction) setComposerActionInput?.("");

    const resolveDraftKeyAtSend = () => {
      if (!accountIdAtSend) return draftKeyAtSend;
      const resolvedChapterId = chapterIdAtSend || (
        activeReadScopeRef.current.roleId === roleIdAtSend
          ? getConversationScope(roleIdAtSend)?.chapterId
          : undefined
      );
      return `${accountIdAtSend}:${roleIdAtSend}:${resolvedChapterId || "active"}`;
    };
    const persistRestoredDraft = (
      submitted: string,
      draftKey: string,
      resolvedKey: string,
      currentInput: string,
    ) => {
      const currentDraftKey = conversationDraftKeyRef.current;
      const isCurrentConversation = currentDraftKey === draftKeyAtSend || currentDraftKey === resolveDraftKeyAtSend();
      const hasNewerComposerEdit = isCurrentConversation
        && (composerEditRevisionByConversationRef.current[editScopeKeyAtSend] || 0) !== editRevisionAtSend;
      const storedDraft = useChatStore.getState().draftByConversationKey[resolvedKey || draftKey];
      const restoredDraft = resolveSubmittedDraftOutcome({
        succeeded: false,
        submittedDraft: submitted,
        storedDraft,
        currentComposerDraft: currentInput,
        hasNewerComposerEdit,
      }).draftToRestore || submitted;
      setConversationDraft(resolvedKey || draftKey, restoredDraft);
      if (resolvedKey && resolvedKey !== draftKey) {
        clearConversationDraft(draftKey);
      }
      return { isCurrentConversation, restoredDraft };
    };
    const computeDraftSuccessOutcome = (
      submitted: string,
      draftKey: string,
      resolvedKey: string,
      currentInput: string,
    ) => {
      if (draftKey !== resolvedKey) {
        migrateConversationDraft(draftKey, resolvedKey);
      }
      const currentDraftKey = conversationDraftKeyRef.current;
      const isCurrentConversation = currentDraftKey === draftKeyAtSend || currentDraftKey === resolveDraftKeyAtSend();
      const hasNewerComposerEdit = isCurrentConversation
        && (composerEditRevisionByConversationRef.current[editScopeKeyAtSend] || 0) !== editRevisionAtSend;
      const storedDraft = useChatStore.getState().draftByConversationKey[resolvedKey || draftKey];
      const draftOutcome = resolveSubmittedDraftOutcome({
        succeeded: true,
        submittedDraft: submitted,
        storedDraft,
        currentComposerDraft: currentInput,
        hasNewerComposerEdit,
      });
      return {
        isCurrentConversation,
        shouldClearStoredDraft: draftOutcome.shouldClearStoredDraft,
      };
    };
    const restoreSubmittedDraft = (restoreAction = true) => {
      const resolvedDraftKey = resolveDraftKeyAtSend();
      if (hasSpeech) {
        const { isCurrentConversation, restoredDraft } = persistRestoredDraft(
          submittedDraft,
          draftKeyAtSend,
          resolvedDraftKey,
          inputRef.current,
        );
        if (isCurrentConversation) setComposerInput(restoredDraft);
      }
      if (restoreAction && hasAction && setComposerActionInput && actionInputRef) {
        const { isCurrentConversation, restoredDraft: restoredAction } = persistRestoredDraft(
          actionText,
          `${draftKeyAtSend}:action`,
          `${resolvedDraftKey}:action`,
          actionInputRef.current,
        );
        if (isCurrentConversation) setComposerActionInput(restoredAction);
      }
    };

    let actionSent = false;
    try {
      const combinedSharedTurn = hasAction && hasSpeech && localGameReadsEnabled();
      if (hasAction && !combinedSharedTurn) {
        const actionQuote = hasSpeech ? undefined : replyAtSend;
        const actionResult = await sendMessage(config.companionName, roleIdAtSend, actionText, chapterIdAtSend, actionQuote, "action");
        if (actionResult.ok === false) {
          if (!hasSpeech && actionResult.quoteUnavailable) {
            quotedReply.clearSent(replyAtSend);
            if (conversationDraftKeyRef.current === draftKeyAtSend) showSendError("引用的消息已不可用，请重新发送");
          }
          if (!actionResult.retainedInChat) {
            restoreSubmittedDraft(true);
            return;
          }
        }
        actionSent = true;
        if (!hasSpeech) {
          quotedReply.clearSent(replyAtSend);
          triggerT2Haptic("send");
          triggerT2Foley("send");
          stopTypingSignals.handleSent();
          const resolvedDraftKey = resolveDraftKeyAtSend();
          const resolvedActionKey = (resolvedDraftKey || draftKeyAtSend) ? `${resolvedDraftKey || draftKeyAtSend}:action` : "";
          const actionOutcome = computeDraftSuccessOutcome(
            actionText,
            `${draftKeyAtSend}:action`,
            `${resolvedDraftKey}:action`,
            actionInputRef?.current ?? "",
          );
          if (actionOutcome.shouldClearStoredDraft && resolvedActionKey) {
            clearConversationDraft(resolvedActionKey);
          }
          if (actionOutcome.isCurrentConversation) requestAnimationFrame(() => scrollToBottom());
          return;
        }
      }

      const result = await sendMessage(
        config.companionName,
        roleIdAtSend,
        submittedDraft,
        chapterIdAtSend,
        replyAtSend,
        "text",
        combinedSharedTurn ? actionText : undefined,
      );
      if (result.ok === false) {
        if (result.quoteUnavailable) {
          quotedReply.clearSent(replyAtSend);
          if (conversationDraftKeyRef.current === draftKeyAtSend) showSendError("引用的消息已不可用，请重新发送");
        }
        if (!result.retainedInChat) {
          restoreSubmittedDraft(!actionSent);
          return;
        }
      }
      quotedReply.clearSent(replyAtSend);
      triggerT2Haptic("send");
      triggerT2Foley("send");
      stopTypingSignals.handleSent();
      const resolvedDraftKey = resolveDraftKeyAtSend();
      const speechOutcome = computeDraftSuccessOutcome(
        submittedDraft,
        draftKeyAtSend,
        resolvedDraftKey,
        inputRef.current,
      );
      if (speechOutcome.shouldClearStoredDraft) {
        clearConversationDraft(resolvedDraftKey || draftKeyAtSend);
      }
      let isCurrentConversation = speechOutcome.isCurrentConversation;
      if (hasAction) {
        const resolvedActionKey = (resolvedDraftKey || draftKeyAtSend) ? `${resolvedDraftKey || draftKeyAtSend}:action` : "";
        const actionOutcome = computeDraftSuccessOutcome(
          actionText,
          `${draftKeyAtSend}:action`,
          `${resolvedDraftKey}:action`,
          actionInputRef?.current ?? "",
        );
        if (actionOutcome.shouldClearStoredDraft && resolvedActionKey) {
          clearConversationDraft(resolvedActionKey);
        }
        isCurrentConversation = actionOutcome.isCurrentConversation || isCurrentConversation;
      }
      if (isCurrentConversation) requestAnimationFrame(() => scrollToBottom());
    } catch {
      restoreSubmittedDraft(!actionSent);
    } finally {
      sendInFlightRef.current = false;
    }
  };

  const handleSendSticker = async (sticker: RoleSticker | ChatImage) => {
    if (isSending || !config.remoteReady || !config.roleId) return false;
    const roleIdAtSend = config.roleId;
    const chapterIdAtSend = conversationChapterId;
    const replyAtSend = quotedReply.quote;
    const result = await sendSticker(config.companionName, roleIdAtSend, sticker, chapterIdAtSend, replyAtSend);
    if (result === "quote-unavailable") {
      quotedReply.clearSent(replyAtSend);
      showSendError("引用的消息已不可用，请重新发送表情");
      return result;
    }
    if (!result) return false;
    quotedReply.clearSent(replyAtSend);
    triggerT2Haptic("send");
    triggerT2Foley("send");
    const activeScope = activeReadScopeRef.current;
    const isCurrentConversation = activeScope.roleId === roleIdAtSend
      && (chapterIdAtSend === undefined || activeScope.chapterId === chapterIdAtSend);
    if (isCurrentConversation) requestAnimationFrame(() => scrollToBottom());
    return true;
  };

  const handleRetryFailedMessage = () => {
    if (!pendingFailedMessage || !config.roleId) return;
    const message = pendingFailedMessage;
    const roleIdAtSend = config.roleId;
    const chapterIdAtSend = conversationChapterId;
    setPendingFailedMessage(null);
    if (message.deliveryUnknown && !message.canConfirmSend) {
      void reconcileHistory(roleIdAtSend, chapterIdAtSend);
      return;
    }
    void retryMessage(roleIdAtSend, message.id, config.companionName, chapterIdAtSend).then(() => {
      if (message.errorCode === "SHARED_REPLY_FAILED") void reconcileHistory(roleIdAtSend, chapterIdAtSend);
    });
  };

  const handleDeleteFailedMessage = () => {
    if (!pendingFailedMessage || !config.roleId) return;
    const message = pendingFailedMessage;
    setPendingFailedMessage(null);
    const quote = quotedReply.quote;
    void deleteFailedMessage(config.roleId, message.id).then((deleted) => {
      if (deleted && String(quote?.id) === message.id) quotedReply.clearSent(quote);
    });
  };

  useEffect(() => {
    if (error) {
      const t = setTimeout(() => clearError(), 5000);
      return () => clearTimeout(t);
    }
  }, [error, clearError]);

  useEffect(() => {
    autoPlayInitializedRef.current = false;
    seenAssistantMessageIdsRef.current.clear();
    latestAssistantHistoryIdRef.current = 0;
    setNewAssistantMessageCount(0);
  }, [config.roleId, conversationChapterId]);

  const { atmosphereClass, roleAvatarUrl, roleDisplayName, userAvatarUrl, vignetteClass } = useChatPresentation({
    accountId: user?.user_id || "",
    backendPath: config.backendPath,
    emotionScopeKey: relationshipScopeKey,
    emotionState,
    roleDetail,
    roleId: config.roleId,
    roleName: config.roleName,
    userAvatarUrl: user?.avatar_url,
  });
  return { sendNotice, clearSendNotice, sceneMode, composerMessageType, setComposerMessageType, quotedReply, config, features, user, displayTimezone, lifeSnapshot, lifeSnapshotStatus, messages, isSending, isBooting, isRefreshing, hasMore, error, setConversationDraft, composerEditRevisionByConversationRef, conversationEditScopeKey, conversationDraftKey, activeConversationDraftKey, migrateConversationDraft, pendingFailedMessage, setPendingFailedMessage, pendingProactiveFeedback, setPendingProactiveFeedback, proactiveFeedbackState, setProactiveFeedbackState, endRef, scrollRef, isAtBottom, newAssistantMessageCount, announcement, showChatSkeleton, handleLoadMore, handleScroll, handleRevealNewMessages, handleSend, handleSendSticker, handleRetryFailedMessage, handleDeleteFailedMessage, handleProactiveFeedback, roleDisplayName, userAvatarUrl, roleAvatarUrl, atmosphereClass, vignetteClass, stopTypingSignals };

}

export type ChatPageViewScope = ReturnType<typeof useChatPageController>;

export default function ChatPage() {
  return <ChatPageView scope={useChatPageController()} />;
}
