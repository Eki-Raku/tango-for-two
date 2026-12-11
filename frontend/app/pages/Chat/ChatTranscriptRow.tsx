import { memo, useState } from "react";
import { AlertCircle, Info } from "lucide-react";
import { motion } from "framer-motion";
import { ChatImageMessage } from "~/components/chat/ChatImageMessage";
import { ChatMessageAvatar } from "~/components/chat/ChatMessageAvatar";
import { ChatMessageInteraction } from "~/components/chat/ChatMessageInteraction";
import { ChatQuotePreview } from "~/components/chat/ChatQuotePreview";
import { Highlighted } from "~/components/chat/ChatSearchHighlight";
import { formatMessageTime, normalizeMessageTimestamp } from "~/components/chat/messageTimeGrouping";
import { isProactiveContactMessage } from "~/components/chat/proactiveFeedbackMeta";
import { T2Button } from "~/components/ui/t2-button";
import { cn } from "~/lib/utils";
import type { Message } from "~/stores/chat/chatStoreTypes";
import { failedMessageReplyFailed, type FailedMessageNotice } from "./failedMessageRecovery";

export type ChatTranscriptContext = {
  roleId: number;
  backendPath: string;
  companionName: string;
  roleDisplayName: string;
  userAvatarUrl: string;
  roleAvatarUrl: string;
  displayTimezone: string;
  searchActive: boolean;
  searchQuery: string;
  reducedMotion: boolean;
  windowed: boolean;
  jumpToQuote: (id: number) => Promise<void>;
  replyTo?: (message: Message) => void;
  openFailure: (notice: FailedMessageNotice) => void;
  explainContact: (message: Message) => void;
};

export const ChatTranscriptRow = memo(function ChatTranscriptRow({
  msg, context, showAvatar, showTimeSeparator, previousMode, searchCurrent, receiptLabel, isTabStop,
}: {
  msg: Message;
  context: ChatTranscriptContext;
  showAvatar: boolean;
  showTimeSeparator: boolean;
  previousMode?: Message["interactionMode"];
  searchCurrent: boolean;
  receiptLabel?: string;
  isTabStop: boolean;
}) {
  const [controlsOpen, setControlsOpen] = useState(false);
  const controlTabIndex = controlsOpen ? 0 : -1;
  const { roleId, backendPath, companionName, roleDisplayName, userAvatarUrl, roleAvatarUrl, displayTimezone,
    searchActive, searchQuery, reducedMotion, windowed, jumpToQuote, replyTo, openFailure, explainContact } = context;
  const isAction = msg.messageType === "action";
  const isFailedUserMessage = msg.role === "user" && msg.deliveryState === "failed";
  const isFailedReply = isFailedUserMessage && failedMessageReplyFailed(msg);
  const isSendingUserMessage = msg.role === "user" && (msg.deliveryState === "sending" || msg.isOptimistic);
  const canManageProactiveContact = msg.role === "assistant" && isProactiveContactMessage(msg)
    && typeof msg.proactiveEventId === "number" && typeof msg.chapterId === "number" && Boolean(roleId);
  const normalizedTimestamp = normalizeMessageTimestamp(msg.timestamp);
  const messageTime = formatMessageTime(msg.timestamp, displayTimezone);
  const messageAvatar = <ChatMessageAvatar
    role={msg.role}
    visible={showAvatar}
    src={msg.role === "user" ? userAvatarUrl : roleAvatarUrl}
    label={msg.role === "user" ? "用户头像" : `${roleDisplayName}头像`}
    fallback={msg.role === "user" ? companionName.trim().slice(0, 1) || "你" : roleDisplayName.trim().slice(0, 1) || "角"}
    fallbackHref={msg.role === "user" ? "/profile" : roleId ? `/roles/${roleId}/edit` : undefined}
    tabIndex={controlTabIndex}
  />;
  return (
  <motion.div
    layout={searchActive || windowed ? false : "position"}
    initial={reducedMotion || searchActive || windowed ? false : { opacity: 0, y: 6 }}
    animate={{ opacity: 1, y: 0, scale: 1 }}
    exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 4 }}
    transition={{ duration: reducedMotion || searchActive || windowed ? 0 : 0.18, ease: [0.22, 1, 0.36, 1] }}
    className="chat-message-orbit flex flex-col gap-3"
    data-render-window={windowed || undefined}
    data-delivery-state={msg.deliveryState || "sent"}
    data-message-id={msg.id}
    tabIndex={isTabStop ? 0 : -1}
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setControlsOpen(false);
    }}
    onKeyDown={event => {
      const row = event.currentTarget;
      if (event.target === row && event.key === "Enter") {
        const action = row.querySelector<HTMLElement>("[data-chat-row-action]:not(:disabled)");
        if (action) {
          event.preventDefault();
          setControlsOpen(true);
          action.focus();
        }
      } else if (event.target === row && event.key === "F10" && event.shiftKey) {
        event.preventDefault();
        row.querySelector(".chat-message-interaction")?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      } else if (event.key === "Escape" && controlsOpen && row.contains(event.target as Node)) {
        event.stopPropagation();
        setControlsOpen(false);
        row.focus();
      }
    }}
    data-message-job-id={typeof msg.jobId === "number" ? msg.jobId : undefined}
    data-message-role={msg.role}
    data-message-type={msg.messageType || "text"}
    data-message-source={msg.source || "history"}
    data-message-group-head={showAvatar ? "true" : "false"}
    data-search-current={searchCurrent ? "true" : undefined}
  >
    {msg.interactionMode && previousMode && msg.interactionMode !== previousMode &&
      <p className="chat-mode-divider">{msg.interactionMode === "scene" ? "场景互动" : "远程聊天"}</p>}
    {showTimeSeparator && normalizedTimestamp !== null ? (
      <time
        className="chat-message-time-anchor"
        dateTime={new Date(normalizedTimestamp).toISOString()}
      >
        {messageTime}
      </time>
    ) : null}
    <div className={cn("flex", msg.role === "user" ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "flex items-start gap-1.5 md:gap-2",
          msg.role === "assistant" ? "w-full min-w-0" : "max-w-[92%] md:max-w-[78%]",
        )}
      >
        {msg.role === "assistant" ? messageAvatar : null}
        <div className={cn(
          "flex min-w-0 max-w-full flex-col",
          msg.role === "assistant" && "flex-1",
          msg.role === "user" ? "items-end" : "items-start",
        )}>
          <div className="chat-message-bubble-row">
            {isFailedUserMessage && roleId ? (
              <div className="chat-message-side-action" data-side="left">
                <T2Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  data-chat-row-action
                  tabIndex={controlTabIndex}
                  aria-label={isFailedReply ? "处理回复失败的消息" : "处理发送失败的消息"}
                  title={isFailedReply ? "回复失败，点击处理" : "发送失败，点击处理"}
                  onClick={() => openFailure({
                    id: msg.id,
                    content: msg.content,
                    replyFailed: isFailedReply,
                    deliveryUnknown: !isFailedReply && msg.enqueueRejected !== true,
                    canConfirmSend: Boolean(msg.clientOperationId),
                    errorCode: msg.replyErrorCode,
                  })}
                  className="chat-message-retry-button size-11 border border-[var(--t2-danger)] text-[var(--t2-danger)]"
                >
                  <AlertCircle className="size-4" aria-hidden="true" />
                </T2Button>
              </div>
            ) : null}
            <ChatMessageInteraction text={msg.content} enabled={!isFailedUserMessage && !isSendingUserMessage && /^\d+$/.test(msg.id)}
              onReply={replyTo ? () => replyTo(msg) : undefined} tabIndex={controlTabIndex}>
            {(msg.source === "proactive_contact" && msg.metadata?.proactive_reply_parts?.length
              ? msg.metadata.proactive_reply_parts : [msg.content]).map((part, partIndex) => (
            <article key={partIndex}
              aria-label={`${msg.role === "user" ? "你" : roleDisplayName}${isAction ? "的动作" : "说"}`}
              data-group-head={showAvatar ? "true" : "false"}
              title={messageTime || undefined}
              className={cn(
                "t2-motion-safe min-w-0",
                isAction ? "chat-action" : `chat-bubble ${msg.role === "user" ? "chat-bubble-user" : "chat-bubble-assistant"}`,
                partIndex > 0 && "mt-2",
                isSendingUserMessage && "opacity-70"
              )}
            >
              {partIndex === 0 && msg.stickerMetadata && <ChatImageMessage image={msg.stickerMetadata} backendPath={backendPath} tabIndex={controlTabIndex} />}
              {part && <p className="relative z-[1] whitespace-pre-wrap break-words">{searchActive ? <Highlighted text={part} query={searchQuery} /> : part}</p>}
            </article>
            ))}
              {msg.replyTo && <ChatQuotePreview quote={msg.replyTo} roleName={roleDisplayName} tabIndex={controlTabIndex} onJump={id => void jumpToQuote(id)} />}
            </ChatMessageInteraction>
            {canManageProactiveContact ? (
              <div className="chat-message-side-action" data-side="right">
                <T2Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  data-chat-row-action
                  tabIndex={controlTabIndex}
                  onClick={() => explainContact(msg)}
                  className="size-7 text-[var(--t2-ink-2)] opacity-50 hover:opacity-100"
                  aria-label="查看这次主动联系的原因与反馈"
                  title="查看联系原因与反馈"
                >
                  <Info className="size-3" aria-hidden="true" />
                </T2Button>
              </div>
            ) : null}
          </div>
        </div>
        {msg.role === "user" ? messageAvatar : null}
      </div>
    </div>
    {receiptLabel ? <p className="chat-message-receipt">{receiptLabel}</p> : null}
  </motion.div>
  );
});
