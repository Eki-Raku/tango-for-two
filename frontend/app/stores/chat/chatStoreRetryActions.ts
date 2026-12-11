import { businessNow } from "~/lib/business-clock";
import { chatApi } from "~/lib/api";
import { applyQueuedReplyAcknowledgement, mergeQueuedUserAcknowledgement, resolveStopTargetJobId } from "./chatStoreSendActions";
import { errorUserMessage, isApiError } from "~/lib/api-error";
import { appendPresetChat, isPresetRoleId } from "~/lib/preset-chat";
import { mapHistoryToMessages } from "./historyMapping";
import { captureConversationView, conversationViewIsCurrent } from "./realtimeScopes";
import { chatStoreRuntime as rt } from "./chatStoreRuntime";
import { captureCurrentChatRequestSession, chatSessionIsCurrent } from "./chatStoreSession";
import type { ChatStoreGet, ChatStoreSet } from "./chatStoreTypes";

export function createChatRetryActions(set: ChatStoreSet, get: ChatStoreGet) {
  return {
      retryMessage: async (roleId: number, messageId: string, companionName = "玩家", chapterId?: number) => {
        const stateAtStart = get();
        const { messages, isSending } = stateAtStart;
        const requestSession = captureCurrentChatRequestSession();
        if (isSending || !requestSession) return;
        const target = messages.find((message) => message.id === messageId && message.role === "user");
        if (!target || target.deliveryState !== "failed") return;
        const requestView = captureConversationView(
          stateAtStart,
          Number(roleId),
          chapterId ?? target.chapterId,
        );
        if (!conversationViewIsCurrent(stateAtStart, requestView)) return;
        const resolvedChapterId = requestView.chapterId ?? undefined;
        const persistedId = /^\d+$/.test(messageId) ? Number(messageId) : null;
        const retry = persistedId !== null && typeof target.jobId === "number"
          ? { messageId: persistedId, jobId: target.jobId } : undefined;
        const clientOperationId = persistedId === null
          ? target.clientOperationId : retry && `retry-${retry.jobId}-${retry.messageId}`;
        const retryWithoutJob = persistedId === null;
        if (!isPresetRoleId(roleId) && !clientOperationId) return;

        set((state) => ({
          messages: state.messages.map((message) =>
            message.id === messageId
              ? { ...message, deliveryState: "sending", isOptimistic: true }
              : message
          ),
          isSending: true,
          error: null,
        }));

        if (isPresetRoleId(roleId)) {
          try {
            await new Promise((resolve) => setTimeout(resolve, Math.min(780, 260 + target.content.length * 8)));
            const history = appendPresetChat(roleId, target.content);
            set((state) => conversationViewIsCurrent(state, requestView)
              ? { messages: mapHistoryToMessages(history), isSending: false }
              : { isSending: false });
            rt.cacheManager.invalidate(/^chat:/);
          } catch {
            set((state) => conversationViewIsCurrent(state, requestView)
              ? {
                  messages: state.messages.map((message) =>
                    message.id === messageId
                      ? { ...message, deliveryState: "failed", isOptimistic: false }
                      : message
                  ),
                  isSending: false,
                  error: null,
                }
              : { isSending: false });
          }
          return;
        }

        if (!clientOperationId) return;
        const cacheKey = `retry:${roleId}:${messageId}:${Date.now()}`;
        const controller = rt.deduplicator.create(cacheKey);
        try {
          const requestScope = { expectedSessionId: requestSession.sessionId, signal: controller.signal, clientOperationId };
          const media = target.stickerMetadata;
          const queuedAck = retryWithoutJob && media
            ? await chatApi.sendSticker(companionName, roleId, media.sticker_id, undefined, resolvedChapterId, requestScope,
                media.media_kind === "photo" ? "photo" : media.library_scope,
                (media.photos || [media]).map(photo => photo.asset_url), target.content, target.replyTo)
            : await chatApi.sendMessage(companionName, roleId, target.content, undefined, resolvedChapterId,
                retry, requestScope,
                retryWithoutJob ? target.replyTo : undefined, target.messageType);

          if (controller.signal.aborted) {
            set((state) => chatSessionIsCurrent(requestSession.scopeKey) && conversationViewIsCurrent(state, requestView)
              ? {
                  messages: state.messages.map((message) =>
                    message.id === messageId
                      ? { ...message, deliveryState: "failed", isOptimistic: false, enqueueRejected: false }
                      : message
                  ),
                  isSending: false,
                  error: null,
                }
              : { isSending: false });
            return;
          }

          const nextId = queuedAck.user_message_id ? String(queuedAck.user_message_id) : messageId;
          const retriedSourceIds = new Set(queuedAck.source_message_ids.map(String));
          const replyErrorCode = queuedAck.phase === "queued" ? queuedAck.reply_error_code ?? undefined : undefined;
          set((state) => {
            if (!chatSessionIsCurrent(requestSession.scopeKey) || !conversationViewIsCurrent(state, requestView)) {
              return { isSending: false };
            }
            const { jobId, patch } = applyQueuedReplyAcknowledgement(state, requestView, queuedAck, resolveStopTargetJobId(stateAtStart));
            rt.historyWriteGeneration += 1;
            return {
              ...patch,
              messages: (retryWithoutJob
                ? mergeQueuedUserAcknowledgement(state.messages, messageId, queuedAck, {}, target)
                : state.messages).map((message) =>
                message.role === "user" && retriedSourceIds.has(message.id)
                  ? {
                      ...message,
                      id: message.id === messageId ? nextId : message.id,
                      deliveryState: replyErrorCode ? "failed" as const : "sent" as const,
                      replyErrorCode,
                      isOptimistic: false,
                      jobId,
                      enqueueRejected: false,
                    }
                  : message
              ),
              isSending: false,
            };
          });

          rt.cacheManager.invalidate(/^chat:/);
        } catch (error) {
          set((state) => chatSessionIsCurrent(requestSession.scopeKey) && conversationViewIsCurrent(state, requestView)
            ? {
                messages: state.messages.map((message) =>
                  message.id === messageId
                    ? { ...message, deliveryState: "failed", isOptimistic: false, enqueueRejected: retryWithoutJob && isApiError(error) && error.errorCode === "CHAT-3009" && error.httpStatus === 409 }
                    : message
                ),
                isSending: false,
                error: null,
              }
            : { isSending: false });
        } finally {
          rt.deduplicator.release(cacheKey, controller);
        }
      },

      deleteFailedMessage: async (roleId: number, messageId: string) => {
        const stateAtStart = get();
        const target = stateAtStart.messages.find((message) => message.id === messageId && message.role === "user");
        if (!target || target.deliveryState !== "failed") return;
        const requestSession = captureCurrentChatRequestSession();
        if (!requestSession) return;
        const requestScopeKey = requestSession.scopeKey;
        const requestView = captureConversationView(
          stateAtStart,
          Number(roleId),
          target.chapterId,
        );
        const requestIsCurrent = (state = get()) => (
          chatSessionIsCurrent(requestScopeKey)
          && conversationViewIsCurrent(state, requestView)
        );

        const removeLocal = () => {
          if (!requestIsCurrent()) return;
          rt.supersededRetryMessageIds.add(messageId);
          set((state) => requestIsCurrent(state)
            ? {
                messages: state.messages.filter((message) => message.id !== messageId),
                error: null,
              }
            : {});
          rt.cacheManager.invalidate(/^chat:/);
          return true;
        };

        if (isPresetRoleId(roleId) || !/^\d+$/.test(messageId)) {
          return removeLocal();
          return;
        }

        if (!requestIsCurrent()) return;
        const cacheKey = `delete-failed:${requestScopeKey}:${roleId}:${messageId}`;
        const controller = rt.deduplicator.create(cacheKey);
        try {
          await chatApi.deleteFailedMessage(
            roleId,
            Number(messageId),
            undefined,
            { expectedSessionId: requestSession.sessionId, signal: controller.signal },
          );
          if (controller.signal.aborted || !requestIsCurrent()) return;
          return removeLocal();
        } catch (err) {
          if (controller.signal.aborted || !requestIsCurrent()) return;
          set((state) => requestIsCurrent(state)
            ? {
                error: {
                  message: errorUserMessage(err, "删除失败消息失败"),
                  timestamp: businessNow(),
                },
              }
            : {});
        } finally {
          rt.deduplicator.release(cacheKey, controller);
        }
      },

  };
}
