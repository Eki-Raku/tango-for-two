import { captureConversationView, conversationViewIsCurrent } from "~/stores/chat/realtimeScopes";
import { focusChatMessage } from "~/components/chat/locateChatMessage";
import { errorUserMessage } from "~/lib/api-error";
import { sanitizeDiagnosticToken, useShowErrorDetails } from "~/lib/error-details-preference";
import { useChatSearchWindow } from "~/components/chat/useChatSearchWindow";
import { useSceneNavigate } from "~/components/transition/SceneCut";
import { T2Toast } from "~/components/ui/t2-toast";
import { EmptyState } from "~/components/illustrations/EmptyState";
import { RoleCreatedNotice } from "./RoleCreatedNotice";
import {
  AlertCircle,
  ArrowDown,
  Info,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useState } from "react";
import { followChatViewportResize } from "./initialChatLayout";
import { ChatQuotePreview } from "~/components/chat/ChatQuotePreview";
import { ChatMessageLocator } from "~/components/chat/ChatMessageLocator";
import { ChatSearchBar } from "~/components/chat/ChatSearchBar";
import { useChatSearchMode } from "~/components/chat/chatSearchMode";
import { useT2Notice } from "~/hooks/useT2Notice";
import { AnimatePresence, useReducedMotion } from "framer-motion";
import { ChatMessageAvatar } from "~/components/chat/ChatMessageAvatar";
import { isFirstMessageInGroup } from "~/components/chat/messageAvatarGrouping";
import { lastUserMessageReceipt } from "~/components/chat/messageReceipt";
import { shouldShowMessageTimeSeparator } from "~/components/chat/messageTimeGrouping";
import {
  proactiveContactReason,
  proactiveFeedbackCapabilities,
} from "~/components/chat/proactiveContactReason";
import { RelationshipContinuitySheet } from "~/components/chat/RelationshipContinuitySheet";
import { RelationshipStatusSheet } from "~/components/chat/RelationshipStatusSheet";
import {
  PROACTIVE_FEEDBACK_ACTIONS,
} from "~/components/chat/proactiveFeedbackMeta";
import { T2Button } from "~/components/ui/t2-button";
import { UnreadConversations } from "~/components/chat/UnreadConversations";
import { ChatPageComposer } from "./ChatPageComposer";
import { useAccess } from "~/features/access/AccessProvider";
import { SceneReady } from "~/components/transition/SceneCut";
import { ChatTranscriptSkeleton } from "~/components/loading/T2PageSkeletons";
import { ChatWelcome } from "./ChatWelcome";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import { cn } from "~/lib/utils";
import { failedMessageNoticeText } from "./failedMessageRecovery";
import { ChatTranscriptRow, type ChatTranscriptContext } from "./ChatTranscriptRow";
import type { Message } from "~/stores/chat/chatStoreTypes";
import type { ChatPageViewScope } from "./Chat";
import { useChatStore, selectIsRoleTyping } from "~/stores";


export function ChatPageView({ scope }: { scope: ChatPageViewScope }) {
  const access = useAccess();
  const [showErrorDetails] = useShowErrorDetails();
  const navigate = useSceneNavigate();
  const reducedMotion = useReducedMotion();
  const loadedRoleId = useChatStore(state => state.loadedRoleId);
  const { config, user, displayTimezone, messages: loadedMessages, isBooting, isRefreshing, hasMore, error, conversationDraftKey, pendingFailedMessage, setPendingFailedMessage, pendingProactiveFeedback, setPendingProactiveFeedback, proactiveFeedbackState, setProactiveFeedbackState, endRef, scrollRef, isAtBottom, newAssistantMessageCount, showChatSkeleton: delayedChatSkeleton, handleLoadMore, handleScroll, handleRevealNewMessages, handleRetryFailedMessage, handleDeleteFailedMessage, handleProactiveFeedback, roleDisplayName, userAvatarUrl, roleAvatarUrl, atmosphereClass, vignetteClass } = scope;
  const showChatSkeleton = Boolean(config.roleId) && !error && (delayedChatSkeleton || (isBooting && loadedRoleId !== config.roleId));
  const searchWindow = useChatSearchWindow(config.roleId, config.backendPath, scrollRef, Boolean(reducedMotion));
  const messages = searchWindow.messages ?? (loadedRoleId === config.roleId ? loadedMessages : []);
  const keyboardHintId = useId();
  const [focusedRow, setFocusedRow] = useState<{ scope: string; id: string } | null>(null);
  const rowScope = `${conversationDraftKey}:${searchWindow.messages ? "search" : "chat"}`;
  const tabRowId = focusedRow?.scope === rowScope && messages.some(message => message.id === focusedRow.id)
    ? focusedRow.id : messages.at(-1)?.id;
  const isRoleTyping = useChatStore(selectIsRoleTyping);
  const searchActive = useChatSearchMode(state => state.active);
  const searchQuery = useChatSearchMode(state => state.query);
  const searchCurrentId = useChatSearchMode(state => state.currentId);
  useLayoutEffect(() => {
    if (searchActive || isBooting || !config.roleId || !scrollRef.current) return;
    return followChatViewportResize(scrollRef.current);
  }, [conversationDraftKey, config.roleId, isBooting, searchActive, scrollRef]);
  // 换角色或离开聊天页时退出查找；放在聊天页而不是查找条里，StrictMode 重挂载查找条时不会把刚打开的查找关掉。
  useEffect(() => () => useChatSearchMode.getState().close(), [config.roleId]);
  const receipt = searchActive ? null : lastUserMessageReceipt(messages, isRoleTyping);
  const failedNotice = failedMessageNoticeText(pendingFailedMessage);
  const [composerFocusRequest, setComposerFocusRequest] = useState(0);
  const { notice: quoteNotice, showError: quoteError, clearNotice: clearQuoteNotice } = useT2Notice();
  const locate = searchWindow.locate;
  const jumpToQuote = useCallback(async (id: number) => {
    if (!searchActive) {
      if (focusChatMessage(id, scrollRef.current, Boolean(reducedMotion))) return;
      const view = captureConversationView(useChatStore.getState(), config.roleId);
      useChatSearchMode.getState().open();
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      if (!useChatSearchMode.getState().active || !conversationViewIsCurrent(useChatStore.getState(), view)) return;
    }
    await locate(id).catch(reason => quoteError(errorUserMessage(reason, "无法定位这条记录")));
  }, [config.roleId, locate, quoteError, reducedMotion, scrollRef, searchActive]);
  const loadContext = (direction: "older" | "newer") =>
    searchWindow.load(direction).catch(reason => quoteError(errorUserMessage(reason, "无法加载聊天记录")));
  const selectQuote = scope.quotedReply?.select;
  const replyTo = useCallback((msg: Message) => {
    if (!/^\d+$/.test(msg.id)) return;
    if (searchActive) useChatSearchMode.getState().close();
    selectQuote?.({ id: Number(msg.id), role: msg.role, message: msg.content.slice(0, 2000),
      has_image: Boolean(msg.stickerMetadata), message_type: msg.messageType });
    setComposerFocusRequest(value => value + 1);
  }, [searchActive, selectQuote]);
  const explainContact = useCallback((msg: Message) => {
    if (!config.roleId || typeof msg.chapterId !== "number" || typeof msg.proactiveEventId !== "number") return;
    setPendingProactiveFeedback({ roleId: config.roleId, chapterId: msg.chapterId, proactiveEventId: msg.proactiveEventId,
      reason: proactiveContactReason(msg.metadata?.event_pool), capabilities: proactiveFeedbackCapabilities(msg.metadata?.proactive_feedback) });
    setProactiveFeedbackState({ kind: "idle" });
  }, [config.roleId, setPendingProactiveFeedback, setProactiveFeedbackState]);
  const windowed = !searchActive && messages.length > 80;
  const transcriptContext = useMemo<ChatTranscriptContext>(() => ({
    roleId: config.roleId, backendPath: config.backendPath, companionName: config.companionName,
    roleDisplayName, userAvatarUrl, roleAvatarUrl, displayTimezone, searchActive, searchQuery,
    reducedMotion: Boolean(reducedMotion), windowed, jumpToQuote, replyTo,
    openFailure: setPendingFailedMessage, explainContact,
  }), [config.roleId, config.backendPath, config.companionName, roleDisplayName, userAvatarUrl, roleAvatarUrl, displayTimezone,
    searchActive, searchQuery, reducedMotion, windowed, jumpToQuote, replyTo, setPendingFailedMessage, explainContact]);
  return (
    <section className="chat-shell relative flex h-full min-h-0 w-full flex-col overflow-hidden">
      <SceneReady state={!config.remoteReady ? "pending" : !config.roleId ? "empty" : error ? "error" : isBooting || loadedRoleId !== config.roleId ? "pending" : "ready"} />
      <ChatMessageLocator roleId={config.roleId} backendPath={config.backendPath}
        ready={!isBooting && loadedRoleId === config.roleId} onLocate={jumpToQuote} />
      {/* 情感驱动背景层 */}
      <div className={cn("chat-scene-overlay t2-motion-safe pointer-events-none absolute inset-0 z-0 transition-opacity duration-200", atmosphereClass, vignetteClass)} />
      <div className="chat-scene-topwash pointer-events-none absolute inset-x-0 top-0 z-0 h-32" />

      <T2Toast message={config.roleId ? scope.sendNotice?.message || "" : ""} tone={scope.sendNotice?.tone} onDismiss={scope.clearSendNotice} />
      <T2Toast message={config.roleId ? quoteNotice?.message || "" : ""} tone={quoteNotice?.tone} onDismiss={clearQuoteNotice} />
      <RoleCreatedNotice />
      <UnreadConversations roleId={config.roleId} backendPath={config.backendPath} />

      {/* 消息列表 */}
      <div
        ref={scrollRef}
        onScroll={searchActive ? (event) => {
          if (!searchWindow.messages) return;
          const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
          if (scrollTop <= 1 && searchWindow.older) void loadContext("older");
          else if (scrollHeight - clientHeight - scrollTop <= 1 && searchWindow.newer) void loadContext("newer");
        } : handleScroll}
        className="chat-transcript soft-scrollbar relative z-10 min-h-0 flex-1 overflow-y-auto"
      >
        <div className="flex min-h-full flex-col">
          {/* 加载更多 */}
          {searchWindow.older && <T2Button variant="ghost" disabled={!!searchWindow.loadingDirection}
            onClick={() => void loadContext("older")}>更早的对话</T2Button>}
          {!searchActive && config.roleId && (messages.length > 0 || hasMore) ? <div className="flex items-center gap-3 pb-4 text-xs text-foreground/68">
            <span className="h-px flex-1 bg-border/40" />
            {hasMore ? (
              <T2Button
                type="button"
                variant="ghost"
                onClick={() => void handleLoadMore()}
                className="px-3 py-1 font-[family-name:var(--t2-mono)] text-xs text-[var(--t2-ink-2)] transition-colors hover:text-[var(--t2-ink)]"
              >
                更早的对话
              </T2Button>
            ) : (
              <span>已经到顶了</span>
            )}
            <span className="h-px flex-1 bg-border/40" />
          </div> : null}

          {isRefreshing && !isBooting ? (
            <div className="mb-3 flex justify-center text-xs font-medium text-muted-foreground" aria-live="polite">
              同步中
            </div>
          ) : null}

          <div className="flex min-h-0 flex-1 flex-col">
            <p className="sr-only" role="status" data-chat-delivery-announcement>
              {!searchActive && scope.announcement && <span key={scope.announcement.messageId}>
                {roleDisplayName}发来 {scope.announcement.count} 条新消息
              </span>}
            </p>
            {showChatSkeleton ? (
              <ChatTranscriptSkeleton />
            ) : !config.remoteReady && config.roleId ? (
              <div
                className="flex min-h-[320px] items-center justify-center"
                aria-busy="true"
                aria-live="polite"
              >
                <span className="sr-only">正在连接</span>
                <div className="h-3 w-32 animate-pulse bg-[var(--t2-line)]" aria-hidden="true" />
              </div>
            ) : !config.roleId ? (
              <ChatWelcome />
            ) : messages.length > 0 ? (
              <div
                className="chat-message-log mt-auto pb-2"
                role="region"
                data-chat-transcript
                aria-label={`与${roleDisplayName}的对话`}
                aria-describedby={keyboardHintId}
                onFocus={event => {
                  const row = (event.target as HTMLElement).closest<HTMLElement>("[data-message-id]");
                  const id = row?.dataset.messageId;
                  if (id && event.currentTarget.contains(row) && tabRowId !== id) setFocusedRow({ scope: rowScope, id });
                }}
                onKeyDown={event => {
                  const target = event.target as HTMLElement;
                  if (!target.matches("[data-message-id]")) return;
                  const direction = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
                  if (!direction && event.key !== "Home" && event.key !== "End") return;
                  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(":scope > [data-message-id]")];
                  const index = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : rows.indexOf(target) + direction;
                  event.preventDefault();
                  rows[index]?.focus();
                }}
              >
                <p className="sr-only" id={keyboardHintId}>用上下方向键浏览消息，按回车查看操作。</p>
                <AnimatePresence key={searchActive ? "search" : "live"} initial={false}>
                  {messages.map((msg, index) => {
                    const previous = messages[index - 1];
                    const showTimeSeparator = shouldShowMessageTimeSeparator(messages, index, displayTimezone);
                    return <ChatTranscriptRow key={msg.renderKey ?? msg.id} msg={msg} context={transcriptContext}
                      showTimeSeparator={showTimeSeparator} previousMode={previous?.interactionMode}
                      isTabStop={tabRowId === msg.id}
                      searchCurrent={searchActive && String(searchCurrentId) === msg.id}
                      showAvatar={msg.messageType !== "action" && (isFirstMessageInGroup(messages, index) || showTimeSeparator || previous?.messageType === "action")}
                      receiptLabel={receipt?.index === index ? receipt.label : undefined} />;
                  })}
                </AnimatePresence>
                {isRoleTyping && !searchActive ? (() => {
                  const lastMessage = messages[messages.length - 1];
                  const showTypingAvatar = !lastMessage || lastMessage.role !== "assistant" || lastMessage.messageType === "action";
                  return (
                    <div
                      className="chat-typing-row flex items-start gap-1.5 md:gap-2"
                      data-typing-group-head={showTypingAvatar ? "true" : "false"}
                      aria-label={`${roleDisplayName}正在输入`}
                      role="status"
                    >
                      <ChatMessageAvatar
                        role="assistant"
                        visible={showTypingAvatar}
                        src={transcriptContext.roleAvatarUrl}
                        label={`${roleDisplayName}头像`}
                        fallback={roleDisplayName.trim().slice(0, 1) || "角"}
                        fallbackHref={config.roleId ? `/roles/${config.roleId}/edit` : undefined}
                        tabIndex={-1}
                      />
                      <span
                        className="chat-bubble chat-bubble-assistant"
                        data-group-head={showTypingAvatar ? "true" : "false"}
                        aria-hidden="true"
                      >
                        <span className="chat-typing-dots"><i /><i /><i /></span>
                      </span>
                    </div>
                  );
                })() : null}
              </div>
            ) : (
              <EmptyState
                type="empty-chat"
                title="暂无消息"
                description="发一条消息，开始和 TA 的对话。"
                illustrationWidth={228}
                className="flex-1 py-8"
              />
            )}
          </div>

          {config.roleId && error ? (
            <div className="mt-4 border-2 border-[var(--t2-danger)] bg-[var(--t2-panel)] px-4 py-3 text-sm text-[var(--t2-danger)]">
              {error.message}
            </div>
          ) : null}
          {searchWindow.newer && <T2Button variant="ghost" disabled={!!searchWindow.loadingDirection}
            onClick={() => void loadContext("newer")}>更近的对话</T2Button>}
          <div ref={endRef} />
        </div>
      </div>

      {/* 底部渐变 */}
      <div className="chat-bottom-fade pointer-events-none absolute inset-x-0 bottom-0 z-10 h-32" />

      <ThemedDialog
        open={Boolean(pendingFailedMessage)}
        title={failedNotice.title}
        description={failedNotice.description}
        confirmLabel={pendingFailedMessage?.errorCode === "LOCAL_REPLY_UNCERTAIN" ? "重新生成"
          : pendingFailedMessage?.replyFailed ? "重试回复"
          : pendingFailedMessage?.deliveryUnknown ? pendingFailedMessage.canConfirmSend ? "确认发送" : "刷新记录"
          : "重新发送"}
        confirmDisabled={!access.can("chat.send")}
        cancelLabel="取消"
        icon={<AlertCircle className="size-5 text-destructive" />}
        onConfirm={handleRetryFailedMessage}
        onClose={() => setPendingFailedMessage(null)}
      >
        <div className="border border-[var(--t2-line)] bg-[var(--t2-panel)] p-3">
          <p className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-sm leading-6 text-muted-foreground">
            {pendingFailedMessage?.content}
          </p>
          {showErrorDetails && sanitizeDiagnosticToken(pendingFailedMessage?.errorCode) ? (
            <code className="mt-2 block break-all rounded-[4px] bg-[var(--t2-surface-soft)] px-2 py-1 font-mono text-xs text-[var(--t2-ink)]">
              [{sanitizeDiagnosticToken(pendingFailedMessage?.errorCode)}]
            </code>
          ) : null}
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            {pendingFailedMessage?.errorCode === "LLM-2006" && access.canVisit("/settings?tab=usage") && <T2Button type="button" variant="outline" onClick={() => navigate("/settings?tab=usage")}>查看用量</T2Button>}
            {pendingFailedMessage?.errorCode !== "SHARED_REPLY_FAILED" && <T2Button
              type="button"
              variant="outline"
              onClick={handleDeleteFailedMessage}
              disabled={!access.can("chat.send")}
              className="border-destructive/30 text-destructive hover:bg-destructive/10"
            >
              <Trash2 className="size-4" />
              删除消息
            </T2Button>}
          </div>
        </div>
      </ThemedDialog>

      <ThemedDialog
        open={Boolean(pendingProactiveFeedback)}
        title="这次为什么联系你"
        description={pendingProactiveFeedback?.reason || "只是想和你说说话"}
        confirmLabel="完成"
        cancelLabel="返回聊天"
        icon={<Info className="size-5 text-primary" />}
        onConfirm={() => setPendingProactiveFeedback(null)}
        onClose={() => setPendingProactiveFeedback(null)}
      >
        <div className="grid gap-2 sm:grid-cols-2">
          {pendingProactiveFeedback
            ? PROACTIVE_FEEDBACK_ACTIONS
              .filter(({ action }) => pendingProactiveFeedback.capabilities[action])
              .map(({ action, label, description, icon: ActionIcon }) => (
                <T2Button
                  key={action}
                  type="button"
                  variant="outline"
                  disabled={!access.can("chat.send") || proactiveFeedbackState.kind === "submitting"}
                  onClick={() => void handleProactiveFeedback(action)}
                  className="h-auto min-h-16 w-full justify-start gap-3 whitespace-normal px-3 py-2.5 text-left"
                  aria-pressed={proactiveFeedbackState.kind === "success" && proactiveFeedbackState.action === action}
                >
                  <ActionIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-foreground">{label}</span>
                    <span className="mt-0.5 block text-xs font-normal leading-5 text-muted-foreground">{description}</span>
                  </span>
                </T2Button>
              ))
            : null}
        </div>
        {proactiveFeedbackState.message ? (
          <p
            className={cn(
              "mt-3 text-sm",
              proactiveFeedbackState.kind === "error" ? "text-destructive" : "text-muted-foreground",
            )}
            role={proactiveFeedbackState.kind === "error" ? "alert" : "status"}
            aria-live="polite"
          >
            {proactiveFeedbackState.message}
          </p>
        ) : null}
      </ThemedDialog>

      {config.remoteReady && config.roleId && searchActive ? <div className="chat-interaction-dock" data-search="true">
        <ChatSearchBar key={searchWindow.scopeKey} roleId={config.roleId} roleName={roleDisplayName} backendPath={config.backendPath}
          displayTimezone={displayTimezone} hasMessages={loadedMessages.length > 0 || hasMore} onCancelLocate={searchWindow.cancel}
          onLocate={searchWindow.locate} />
      </div> : null}
      {config.remoteReady && config.roleId && !searchActive ? <div className="chat-interaction-dock">
        <div className="chat-quick-actions" data-quoted={Boolean(scope.quotedReply?.quote) || undefined}>
          <div className="chat-context-actions">
            {access.canVisit("/memory") && <RelationshipContinuitySheet
              enabled={config.remoteReady}
              accountId={user?.user_id ?? ""}
              roleId={config.roleId}
              backendPath={config.backendPath}
              displayTimezone={displayTimezone}
              roleName={roleDisplayName}
            />}
            <RelationshipStatusSheet
              enabled={config.remoteReady}
              roleId={config.roleId}
              backendPath={config.backendPath}
              roleName={roleDisplayName}
            />
          </div>
          {scope.quotedReply?.quote && <ChatQuotePreview quote={scope.quotedReply.quote} roleName={roleDisplayName} onJump={id => void jumpToQuote(id)} onRemove={() => scope.quotedReply.select()} />}

      {/* 滚动到底部 / 新消息按钮 */}
      {!searchActive && (!isAtBottom || newAssistantMessageCount > 0) && messages.length > 0 && (
        <div className="chat-new-messages">
          <T2Button
            type="button"
            variant="outline"
            size={newAssistantMessageCount > 0 ? "sm" : "icon"}
            onClick={handleRevealNewMessages}
            className={cn(
              "flex items-center justify-center",
              newAssistantMessageCount > 0 ? "h-11 px-3" : "size-11",
            )}
            aria-label={newAssistantMessageCount > 0 ? `${newAssistantMessageCount} 条新消息，滚动到底部` : "滚动到底部"}
          >
            <ArrowDown className="size-4" />
            {newAssistantMessageCount > 0 ? <span>{newAssistantMessageCount > 99 ? "99+" : newAssistantMessageCount}<span className="chat-new-message-caption"> 条新消息</span></span> : null}
          </T2Button>
        </div>
      )}

        </div>

      {/* 输入框 */}
      <ChatPageComposer scope={scope} focusRequest={composerFocusRequest} canSend={access.can("chat.send")} />
      </div> : null}
    </section>
  );
}
