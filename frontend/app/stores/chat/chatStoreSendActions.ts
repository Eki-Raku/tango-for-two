import type { QuotedMessage } from "~/lib/api/chat";
import { businessNow } from "~/lib/business-clock";
/**
 * 聊天发送动作模块
 * ------------------------------------------------------------------
 * 从 chatStore.ts 主文件抽取的自包含发送类 action 群与配套纯函数：
 *   - mergeQueuedUserAcknowledgement  把服务端返回的 ack 合并进乐观消息
 *   - queuedAcknowledgementStillOwned 判断乐观消息是否仍归属当前会话视图
 *   - sendMessage                     发送文本消息（含预设角色本地模拟 / 显式停止指令）
 *   - sendSticker                     发送角色表情贴纸
 *   - stopReply                       停止该角色当前章节正在生成的回复
 *   - publishTyping                   上报跨设备输入信号（尽力而为）
 * 逻辑逐字搬移，不改变任何对外行为；store 公开 action 名保持不变。
 */
import { isApiError } from "~/lib/api-error";
import { chatApi, type ChatInputTypingState, type ChatSendAck, type RoleSticker, type ChatImage } from "~/lib/api";
import { appendPresetChat, isPresetRoleId } from "~/lib/preset-chat";
import { mapHistoryToMessages } from "./historyMapping";
import { makeAvailablePresence, presenceFromQueuedAck } from "./presenceParsing";
import { captureConversationView, conversationViewIsCurrent } from "./realtimeScopes";
import { chatStoreRuntime as rt } from "./chatStoreRuntime";
import { captureCurrentChatRequestSession, chatSessionIsCurrent } from "./chatStoreSession";
import type { ChatState, ChatStoreGet, ChatStoreSet, Message } from "./chatStoreTypes";

/** 把服务端返回的 queued ack 合并进乐观消息列表（自 chatStore.ts 顺序保真迁出）。 */
/**
 * 选取点击停止时应当点名的表达身份：已显示首段且尚未结束的回复优先，其次选择等待任务。
 * 没有已知身份时返回 undefined，由服务端按“当前活动表达”处理。
 */
export function resolveStopTargetJobId(state: Pick<ChatState, "pendingReplyJobIds" | "typingJobIds" | "messages">): number | undefined {
  const pending = state.pendingReplyJobIds.filter((id) => Number.isFinite(id) && id > 0);
  const delivering = state.messages.reduceRight<number | undefined>((target, message) =>
    target ?? (message.role === "assistant" && message.jobId !== undefined && pending.includes(message.jobId)
      ? message.jobId : undefined), undefined);
  if (delivering !== undefined) return delivering;
  if (pending.length > 0) return pending[pending.length - 1];
  const typing = state.typingJobIds.filter((id) => Number.isFinite(id) && id > 0);
  return typing.length > 0 ? typing[typing.length - 1] : undefined;
}

/**
 * 把服务端返回的 queued ack 合并进乐观消息：用持久 id 替换乐观 id，
 * 标记已送达，并合并 job / chapter 等元数据。
 */
export function mergeQueuedUserAcknowledgement(
  messages: Message[],
  optimisticId: string,
  queuedAck: ChatSendAck,
  overrides: Partial<Message> = {},
  fallback?: Message,
): Message[] {
  const durableId = queuedAck.user_message_id
    ? String(queuedAck.user_message_id)
    : optimisticId;
  const optimistic = messages.find((message) => message.id === optimisticId);
  const persisted = messages.find((message) => message.id === durableId);
  const base = optimistic ?? persisted ?? fallback;
  if (!base) return messages;
  const replyErrorCode = queuedAck.phase === "queued" ? queuedAck.reply_error_code ?? undefined : undefined;

  const acknowledged: Message = {
    ...base,
    ...(persisted ?? {}),
    ...(optimistic ?? {}),
    ...overrides,
    id: durableId,
    messageType: queuedAck.message_type ?? base.messageType,
    interactionMode: queuedAck.interaction_mode ?? base.interactionMode,
    isOptimistic: false,
    deliveryState: replyErrorCode ? "failed" : "sent",
    replyErrorCode,
    jobId: queuedAck.phase === "stopped" ? undefined : queuedAck.job_id ?? undefined,
    enqueueRejected: false,
    chapterId: queuedAck.chapter_id ?? optimistic?.chapterId ?? persisted?.chapterId,
  };
  const merged = messages.filter(
    (message) => message.id !== optimisticId && message.id !== durableId,
  );
  merged.push(acknowledged);
  const numeric = merged
    .filter((message) => /^\d+$/.test(message.id))
    .sort((left, right) => Number(left.id) - Number(right.id));
  return [...numeric, ...merged.filter((message) => !/^\d+$/.test(message.id))];
}

/**
 * 乐观消息仍归属当前会话视图时返回 true：会话作用域未变，且（视图仍最新
 * 或该乐观消息仍存在于消息列表中）。
 */
/** 判断乐观消息是否仍归属当前会话视图（自 chatStore.ts 顺序保真迁出）。 */
export function queuedAcknowledgementStillOwned(
  state: ChatState,
  requestScopeKey: string,
  requestView: ReturnType<typeof captureConversationView>,
  optimisticId: string,
): boolean {
  return chatSessionIsCurrent(requestScopeKey) && (
    conversationViewIsCurrent(state, requestView)
    || state.messages.some(
      (message) => message.id === optimisticId && message.isOptimistic,
    )
  );
}

/** 首条持久来信的回执建立会话身份，不能依赖尚不存在的历史或未知 SSE 来选世界。 */
function acknowledgedConversationScope(
  state: ChatState,
  view: ReturnType<typeof captureConversationView>,
  ack: ChatSendAck,
): Partial<ChatState> {
  const chapterId = Number(ack.chapter_id);
  if (!conversationViewIsCurrent(state, view) || Number(ack.role_id) !== view.roleId
      || !Number.isSafeInteger(chapterId) || chapterId <= 0) return {};
  const current = state.conversationScopeByRoleId[view.roleId];
  if ((view.chapterId !== null && view.chapterId !== chapterId)
      || (current && current.chapterId !== chapterId)) return {};
  return {
    loadedChapterId: chapterId,
    requestedChapterId: chapterId,
    conversationScopeByRoleId: {
      ...state.conversationScopeByRoleId,
      [view.roleId]: {
        chapterId,
        lineageId: current?.lineageId ?? null,
        latestHistoryId: Math.max(current?.latestHistoryId ?? 0, ack.user_message_id),
      },
    },
  };
}

export function applyQueuedReplyAcknowledgement(
  state: ChatState,
  view: ReturnType<typeof captureConversationView>,
  ack: ChatSendAck,
  previousStopTarget?: number,
) {
  const stopped = ack.phase === "stopped";
  const jobId = stopped ? undefined : ack.job_id ?? undefined;
  if (!conversationViewIsCurrent(state, view)) return { jobId, patch: {} };
  const stoppedJob = stopped ? ack.job_id ?? (ack.reply_pending === undefined ? previousStopTarget : undefined) : undefined;
  const finishedJob = stoppedJob ?? (ack.reply_pending === false ? jobId : undefined);
  if (finishedJob !== undefined) rt.terminalJobIds.add(String(finishedJob));
  if (jobId !== undefined) rt.latestConfirmedJobByRole.set(view.roleId, jobId);
  const pending = state.pendingReplyJobIds.filter(id => id !== finishedJob);
  const waiting = jobId !== undefined && !rt.terminalJobIds.has(String(jobId));
  const pendingReplyJobIds = waiting && !pending.includes(jobId) ? [...pending, jobId] : pending;
  return {
    jobId,
    patch: {
      ...acknowledgedConversationScope(state, view, ack),
      pendingReplyJobIds,
      isAwaitingHumanizedReply: pendingReplyJobIds.length > 0,
      typingJobIds: state.typingJobIds.filter(id => id !== finishedJob),
      rolePresence: stopped && pendingReplyJobIds.length === 0
        ? makeAvailablePresence("刚刚停下了", "queued_ack")
        : ack.phase === "queued" && waiting ? presenceFromQueuedAck(ack) : state.rolePresence,
    },
  };
}

export function createChatSendActions(set: ChatStoreSet, get: ChatStoreGet) {
  return {
    // 发送消息
    sendMessage: async (
      companionName: string,
      roleId: number,
      content: string,
      chapterId?: number,
      replyTo?: QuotedMessage,
      messageType: "text" | "action" = "text",
      actionContent?: string,
    ) => {
      const stateAtStart = get();
      const { isSending } = stateAtStart;
      const requestSession = captureCurrentChatRequestSession();

      const hasCombinedAction = Boolean(actionContent?.trim()) && Boolean(content.trim());
      if (!content.trim() || isSending || !requestSession) return { ok: false };
      const requestView = captureConversationView(stateAtStart, Number(roleId), chapterId);
      if (!conversationViewIsCurrent(stateAtStart, requestView)) return { ok: false };
      const resolvedChapterId = requestView.chapterId ?? undefined;

      const clientOperationId = crypto.randomUUID();
      const optimisticId = `${clientOperationId}-user`;
      const optimisticActionId = hasCombinedAction ? `${clientOperationId}-action` : null;
      const now = businessNow();
      const optimisticActionMessage: Message | null = optimisticActionId ? {
        id: optimisticActionId,
        renderKey: optimisticActionId,
        clientOperationId,
        role: "user",
        content: actionContent!,
        messageType: "action",
        timestamp: now,
        isOptimistic: true,
        deliveryState: "sending",
        chapterId: resolvedChapterId,
      } : null;
      const optimisticUserMessage: Message = {
        id: optimisticId,
        renderKey: optimisticId,
        clientOperationId,
        role: "user",
        content,
        messageType: hasCombinedAction ? "text" : messageType,
        replyTo,
        timestamp: now,
        isOptimistic: true,
        deliveryState: "sending",
        chapterId: resolvedChapterId,
      };
      const optimisticBatch = optimisticActionMessage ? [optimisticActionMessage, optimisticUserMessage] : [optimisticUserMessage];
      const optimisticIds = new Set(optimisticBatch.map((item) => item.id));

      set((state) => ({
        messages: [...state.messages, ...optimisticBatch],
        isSending: true,
        error: null,
      }));

      if (isPresetRoleId(roleId)) {
        try {
          await new Promise((resolve) => setTimeout(resolve, Math.min(780, 260 + content.length * 8)));
          if (!chatSessionIsCurrent(requestSession.scopeKey)) return { ok: false };
          const history = appendPresetChat(roleId, content);

          set((state) => conversationViewIsCurrent(state, requestView)
            ? { messages: mapHistoryToMessages(history), isSending: false }
            : { isSending: false });

          rt.cacheManager.invalidate(/^chat:/);
          return { ok: true, messageId: optimisticId };
        } catch {
          set((state) => conversationViewIsCurrent(state, requestView)
            ? {
                messages: state.messages.map((message) =>
                  optimisticIds.has(message.id)
                    ? { ...message, isOptimistic: false, deliveryState: "failed" }
                    : message
                ),
                isSending: false,
                error: null,
              }
            : { isSending: false });

          return { ok: false };
        }
      }

      const cacheKey = `send:${roleId}:${Date.now()}`;
      const controller = rt.deduplicator.create(cacheKey);
      const parts = hasCombinedAction
        ? [{ type: "action" as const, text: actionContent! }, { type: "text" as const, text: content }]
        : undefined;
      const replyOnPart = replyTo ? (hasCombinedAction ? 1 : 0) : undefined;

      try {
        if (!chatSessionIsCurrent(requestSession.scopeKey)) return { ok: false };
        controller.signal.throwIfAborted();
        const queuedAck = await chatApi.sendMessage(
          companionName,
          roleId,
          content,
          undefined,
          resolvedChapterId,
          undefined,
          { expectedSessionId: requestSession.sessionId, signal: controller.signal, clientOperationId },
          replyTo,
          hasCombinedAction ? "text" : messageType,
          parts,
          parts ? replyOnPart : undefined,
        );

        if (!chatSessionIsCurrent(requestSession.scopeKey)) return { ok: false };
        if (controller.signal.aborted) {
          set((state) => chatSessionIsCurrent(requestSession.scopeKey) && conversationViewIsCurrent(state, requestView)
            ? {
                messages: state.messages.map((message) =>
                  optimisticIds.has(message.id)
                    ? { ...message, isOptimistic: false, deliveryState: "failed" }
                    : message
                ),
                isSending: false,
                error: null,
              }
            : { isSending: false });
          return { ok: false, retainedInChat: get().messages.some(message => message.clientOperationId === clientOperationId) };
        }

        const isStoppedAck = queuedAck.phase === "stopped";
        set((state) => {
          if (!queuedAcknowledgementStillOwned(state, requestSession.scopeKey, requestView, optimisticId)) {
            return { isSending: false };
          }
          const { patch } = applyQueuedReplyAcknowledgement(state, requestView, queuedAck, resolveStopTargetJobId(stateAtStart));
          let nextMessages = state.messages;
          if (optimisticActionMessage && optimisticActionId) {
            const actionDurableId = queuedAck.source_message_ids?.[0];
            nextMessages = mergeQueuedUserAcknowledgement(
              nextMessages,
              optimisticActionId,
              {
                ...queuedAck,
                user_message_id: actionDurableId ?? 0,
                message_type: "action",
              },
              { messageType: "action", jobId: undefined, deliveryState: "sent", replyErrorCode: undefined },
              optimisticActionMessage,
            );
          }
          nextMessages = mergeQueuedUserAcknowledgement(
            nextMessages,
            optimisticId,
            {
              ...queuedAck,
              user_message_id: hasCombinedAction
                ? (queuedAck.source_message_ids?.[1] ?? queuedAck.user_message_id)
                : queuedAck.user_message_id,
              message_type: hasCombinedAction ? "text" : queuedAck.message_type,
            },
            {},
            optimisticUserMessage,
          );
          return {
            ...patch,
            messages: nextMessages,
            isSending: false,
          };
        });

        if (isStoppedAck && queuedAck.job_id != null) void get().hydrateActiveReply(Number(roleId), resolvedChapterId ?? undefined);
        rt.cacheManager.invalidate(/^chat:/);
        return { ok: true, messageId: queuedAck.user_message_id ? String(queuedAck.user_message_id) : optimisticId };
      } catch (error) {
        if (!chatSessionIsCurrent(requestSession.scopeKey)) return { ok: false };
        if (replyTo && isApiError(error) && error.errorCode === "CHAT-3010") {
          set((state) => ({
            isSending: false,
            ...(conversationViewIsCurrent(state, requestView) ? {
              messages: state.messages.filter((message) => !optimisticIds.has(message.id)),
              error: null,
            } : {}),
          }));
          return { ok: false, quoteUnavailable: true };
        }
        set((state) => chatSessionIsCurrent(requestSession.scopeKey) && conversationViewIsCurrent(state, requestView)
          ? {
              messages: state.messages.map((message) =>
                optimisticIds.has(message.id)
                  ? { ...message, isOptimistic: false, deliveryState: "failed", enqueueRejected: isApiError(error) && error.errorCode === "CHAT-3009" && error.httpStatus === 409 }
                  : message
              ),
              isSending: false,
              error: null,
            }
          : { isSending: false });
        return { ok: false, retainedInChat: get().messages.some(message => message.clientOperationId === clientOperationId) };
      } finally {
        rt.deduplicator.release(cacheKey, controller);
      }
    },

    // 发送角色表情贴纸
    sendSticker: async (
      companionName: string,
      roleId: number,
      sticker: RoleSticker | ChatImage,
      chapterId?: number,
      replyTo?: QuotedMessage,
    ) => {
      const stateAtStart = get();
      const requestSession = captureCurrentChatRequestSession();
      if (stateAtStart.isSending || isPresetRoleId(roleId) || !requestSession) return false;
      const requestView = captureConversationView(stateAtStart, Number(roleId), chapterId);
      if (!conversationViewIsCurrent(stateAtStart, requestView)) return false;
      const resolvedChapterId = requestView.chapterId ?? undefined;
      const clientOperationId = crypto.randomUUID();
      const optimisticId = `${clientOperationId}-user`;
      const optimisticUserMessage: Message = {
        id: optimisticId,
        renderKey: optimisticId,
        clientOperationId,
        role: "user",
        content: "caption" in sticker ? sticker.caption || "" : "",
        replyTo,
        timestamp: businessNow(),
        isOptimistic: true,
        deliveryState: "sending",
        chapterId: resolvedChapterId,
        stickerType: "role_sticker",
        stickerMetadata: {
          sticker_id: sticker.id,
          ...("library_scope" in sticker && sticker.library_scope === "account" ? { library_scope: "account" as const } : {}),
          ...("library_scope" in sticker && sticker.library_scope === "photo" ? { media_kind: "photo" as const, photos: sticker.photos || [{ asset_url: sticker.asset_url, mime_type: sticker.mime_type }] } : {}),
          asset_url: sticker.asset_url,
          label: sticker.label,
          mime_type: sticker.mime_type,
        },
      };
      set((state) => ({
        messages: [...state.messages, optimisticUserMessage],
        isSending: true,
        error: null,
      }));
      const cacheKey = `send-sticker:${roleId}:${Date.now()}`;
      const controller = rt.deduplicator.create(cacheKey);
      try {
        const queuedAck = await chatApi.sendSticker(
          companionName,
          roleId,
          sticker.id,
          undefined,
          resolvedChapterId,
          { expectedSessionId: requestSession.sessionId, signal: controller.signal, clientOperationId },
          "library_scope" in sticker ? sticker.library_scope : undefined,
          "photos" in sticker ? (sticker.photos || [sticker]).map(photo => photo.asset_url) : [sticker.asset_url],
          "caption" in sticker ? sticker.caption : undefined,
          replyTo,
        );
        if (!chatSessionIsCurrent(requestSession.scopeKey)) return false;
        if (controller.signal.aborted) {
          set((state) => chatSessionIsCurrent(requestSession.scopeKey) && conversationViewIsCurrent(state, requestView)
            ? {
                messages: state.messages.map((message) => message.id === optimisticId
                  ? { ...message, isOptimistic: false, deliveryState: "failed" }
                  : message),
                isSending: false,
                error: null,
              }
            : { isSending: false });
          return false;
        }
        const isStoppedAck = queuedAck.phase === "stopped";
        set((state) => {
          if (!queuedAcknowledgementStillOwned(state, requestSession.scopeKey, requestView, optimisticId)) {
            return { isSending: false };
          }
          const { patch } = applyQueuedReplyAcknowledgement(state, requestView, queuedAck, resolveStopTargetJobId(stateAtStart));
          return {
            ...patch,
            messages: mergeQueuedUserAcknowledgement(
              state.messages,
              optimisticId,
              queuedAck,
              {
                stickerMetadata: isStoppedAck
                  ? optimisticUserMessage.stickerMetadata
                  : queuedAck.sticker_metadata ?? optimisticUserMessage.stickerMetadata,
              },
              optimisticUserMessage,
            ),
            isSending: false,
          };
        });
        rt.cacheManager.invalidate(/^chat:/);
        return true;
      } catch (error) {
        if (!chatSessionIsCurrent(requestSession.scopeKey)) return false;
        if (replyTo && isApiError(error) && error.errorCode === "CHAT-3010") {
          set((state) => ({
            isSending: false,
            ...(conversationViewIsCurrent(state, requestView) ? {
              messages: state.messages.filter((message) => message.id !== optimisticId),
              error: null,
            } : {}),
          }));
          return "quote-unavailable" as const;
        }
        set((state) => chatSessionIsCurrent(requestSession.scopeKey) && conversationViewIsCurrent(state, requestView)
          ? {
              messages: state.messages.map((message) => message.id === optimisticId
                ? { ...message, isOptimistic: false, deliveryState: "failed", enqueueRejected: isApiError(error) && error.errorCode === "CHAT-3009" && error.httpStatus === 409 }
                : message),
              isSending: false,
              error: null,
            }
          : { isSending: false });
        return false;
      } finally {
        rt.deduplicator.release(cacheKey, controller);
      }
    },

    // 停止回复：按服务端确认的表达身份清理等待 / 输入态。
    // 同一角色 + 章节已有停止请求在飞时不会重复发出，成功后可以再次停止新任务。
    stopReply: async (roleId: number, chapterId?: number, jobId?: number) => {
      const stateAtStart = get();
      const requestSession = captureCurrentChatRequestSession();
      if (!requestSession || isPresetRoleId(roleId)) return;
      const requestView = captureConversationView(stateAtStart, Number(roleId), chapterId);
      const resolvedChapterId = requestView.chapterId;
      if (resolvedChapterId === null || !conversationViewIsCurrent(stateAtStart, requestView)) return;
      // 点击时认定的表达身份：优先使用调用方点名，否则取当前等待中最新的一个。
      // 服务端只取消这一版；请求迟到时不会退而取消后来新建的表达。
      const stopTargetJobId = jobId ?? resolveStopTargetJobId(stateAtStart);
      // 只清理请求发起时已知的等待身份：请求在飞期间新入队的任务不能被迟到的停止响应抹掉。
      const stopTargetJobIds = new Set([
        ...stateAtStart.pendingReplyJobIds,
        ...stateAtStart.typingJobIds,
      ]);
      const cacheKey = `chat-stop:${requestSession.scopeKey}:${roleId}:${resolvedChapterId}`;
      if (rt.deduplicator.has(cacheKey)) return;
      const controller = rt.deduplicator.create(cacheKey);
      let ack: Awaited<ReturnType<typeof chatApi.stopReply>>;
      try {
        ack = await chatApi.stopReply({
          roleId: Number(roleId),
          chapterId: resolvedChapterId,
          jobId: stopTargetJobId,
          expectedSessionId: requestSession.sessionId,
          signal: controller.signal,
        });
      } catch {
        // 停止失败必须让用户看得见，并保持当前等待态以便直接再点一次。
        if (chatSessionIsCurrent(requestSession.scopeKey) && conversationViewIsCurrent(get(), requestView)) {
          set({
            rolePresence: {
              kind: "delayed",
              label: "没能停下",
              detail: "可以再点一次停止",
              source: "sse",
              updatedAt: Date.now(),
            },
          });
        }
        return;
      } finally {
        rt.deduplicator.release(cacheKey, controller);
      }
      if (controller.signal.aborted) return;
      if (!chatSessionIsCurrent(requestSession.scopeKey) || !conversationViewIsCurrent(get(), requestView)) return;
      const acknowledgedJobId = Number(ack?.job_id);
      const hasAcknowledgedJobId = Number.isFinite(acknowledgedJobId) && acknowledgedJobId > 0;
      if (hasAcknowledgedJobId) {
        rt.terminalJobIds.add(String(acknowledgedJobId));
      } else {
        for (const id of stopTargetJobIds) {
          rt.terminalJobIds.add(String(id));
        }
      }
      const isStopTarget = (jobId: number) => hasAcknowledgedJobId
        ? jobId === acknowledgedJobId
        : stopTargetJobIds.has(jobId);
      set((state) => {
        const pendingReplyJobIds = state.pendingReplyJobIds.filter((id) => !isStopTarget(id));
        const typingJobIds = state.typingJobIds.filter((id) => !isStopTarget(id));
        return {
          pendingReplyJobIds,
          typingJobIds,
          isAwaitingHumanizedReply: pendingReplyJobIds.length > 0,
          rolePresence: makeAvailablePresence(
            acknowledgedJobId && ack?.cancelled === false ? "没有需要停下的内容" : "刚刚停下了",
            "sse",
          ),
        };
      });
      if (ack?.cancelled && hasAcknowledgedJobId) void get().hydrateActiveReply(Number(roleId), resolvedChapterId);
      rt.cacheManager.invalidate(/^chat:/);
    },

    // 跨设备输入信号：短时提示，失败静默，不影响输入与发送。
    publishTyping: async (roleId: number, chapterId: number | undefined, state: ChatInputTypingState) => {
      const requestSession = captureCurrentChatRequestSession();
      if (!requestSession || isPresetRoleId(roleId)) return;
      const stateAtStart = get();
      const requestView = captureConversationView(stateAtStart, Number(roleId), chapterId);
      const resolvedChapterId = requestView.chapterId;
      if (resolvedChapterId === null || !conversationViewIsCurrent(stateAtStart, requestView)) return;
      try {
        await chatApi.sendTyping({
          roleId: Number(roleId),
          chapterId: resolvedChapterId,
          state,
          expectedSessionId: requestSession.sessionId,
        });
      } catch {
        // 输入提示是增强信号：失败不影响聊天主链路。
      }
    },
  };
}
