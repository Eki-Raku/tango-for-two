import { request, type SessionBoundRequestOptions } from "./core";

export type ProactiveFeedbackCapabilities = {
  less_like_this: boolean;
  suppress_source: boolean;
  reduce_today: boolean;
  pause: boolean;
};

export type ProactiveMessageMetadata = Record<string, unknown> & {
  proactive_feedback?: ProactiveFeedbackCapabilities;
};

export type QuotedMessage = {
  id: number | null;
  cursor?: number;
  part?: number;
  role: "user" | "assistant";
  message: string;
  has_image: boolean;
  message_type?: "text" | "action";
};

export type HistoryMessage = {
  message_type?: "text" | "action";
  interaction_mode?: "remote" | "scene" | null;
  reply_to?: QuotedMessage | null;
  id: number;
  message_cursor?: number;
  message_part?: number;
  chapter_id?: number | null;
  role: "user" | "assistant";
  message: string;
  channel?: string;
  source?: string;
  proactive_event_id?: number;
  metadata?: ProactiveMessageMetadata;
  timestamp?: number;
  role_read_at?: number | null;
  client_operation_id?: string;
  reply_error_code?: string;
  humanized_reply_job_id?: number;
  job_id?: number;
  delivery_state?: "sent" | "failed";
  sticker_type?: "role_sticker" | null;
  sticker_metadata?: StickerMessageMetadata | null;
};

export type ChatSearchMessageType = "text" | "action" | "scene" | "sticker";
export type ChatHistorySearchFilters = {
  message_types?: ChatSearchMessageType[];
  date_from?: string;
  date_to?: string;
  sender?: "user" | "assistant";
  before_id?: number;
  limit?: number;
};

export type StickerMessageMetadata = {
  sticker_id: number;
  media_kind?: "photo";
  photos?: { asset_url: string; mime_type: string }[];
  asset_url: string;
  label: string;
  mime_type: string;
  library_scope?: "account";
};

export type CharacterActivity = {
  role_id?: number;
  label?: string;
  activity?: string;
  reason?: string;
  until_ts?: number;
  interruptibility?: "free" | "delayed" | "blocked" | string;
  [key: string]: unknown;
};

export type RolePresenceApiStatus = {
  role_id?: number | string;
  kind?: string;
  status?: string;
  state?: string;
  availability?: string;
  interruptibility?: string;
  label?: string;
  activity?: string;
  detail?: string;
  reason?: string;
  until_ts?: number | string | null;
  end_ts?: number | string | null;
  next_available_at?: number | string | null;
  current?: {
    kind?: string;
    status?: string;
    state?: string;
    availability?: string;
    interruptibility?: string;
    label?: string;
    activity?: string;
    detail?: string;
    reason?: string;
    until_ts?: number | string | null;
    end_ts?: number | string | null;
    next_available_at?: number | string | null;
    [key: string]: unknown;
  } | null;
  active_block?: {
    start?: string;
    end?: string;
    kind?: string;
    availability?: string;
    interruptibility?: string;
    label?: string;
    activity?: string;
    detail?: string;
    note?: string;
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
};

export type QueuedChatAck = {
  message_type?: "text" | "action";
  interaction_mode?: "remote" | "scene" | null;
  phase: "queued";
  job_id: number | null;
  role_id: number;
  chapter_id: number;
  burst_key: string;
  user_message_id: number;
  source_message_ids: number[];
  selected_message_ids: number[];
  skipped_message_ids: number[];
  generation_due_at: number;
  reply_pending?: boolean;
  reply_error_code?: string | null;
  quiet_deferred_until?: number | null;
  activity?: CharacterActivity | null;
  sticker_type?: "role_sticker" | null;
  sticker_metadata?: StickerMessageMetadata | null;
  /** 生成中补充：文本并入正在生成的回复时由后端标记。 */
  supplement?: boolean;
};

/** 显式停止指令的发送回执：只落地用户消息，不进入等待态。 */
export type StoppedSendAck = {
  message_type?: "text" | "action";
  interaction_mode?: "remote" | "scene" | null;
  phase: "stopped";
  role_id: number;
  chapter_id: number;
  user_message_id: number;
  job_id: number | null;
  stopped_parts: number;
  cancelled: boolean;
  source_message_ids: number[];
  reply_pending?: false;
};

export type ChatSendAck = QueuedChatAck | StoppedSendAck;

type ChatSendRequestOptions = SessionBoundRequestOptions & { clientOperationId: string };

/** POST /chat/stop 的回执。 */
export type ChatActiveReplyAck = {
  phase: "idle" | "pending" | "running" | "delivering";
  job_id: number | null;
  role_id: number;
  chapter_id: number | null;
  lineage_id: string | null;
  input_revision: number | null;
  part_count: number;
  published_parts: number;
  generation_due_at?: number | null;
  quiet_deferred_until?: number | null;
  source_message_ids: number[];
};

export type ChatStopAck = {
  phase: "stopped" | "idle";
  job_id: number | null;
  role_id: number;
  chapter_id: number;
  stopped_parts: number;
  cancelled: boolean;
};

/** 跨设备输入信号状态；与后端模型生成中的 typing 是两回事。 */
export type ChatInputTypingState = "typing" | "idle";

export type ChatTypingAck = { accepted: true };

export type DeleteFailedMessageResult = {
  deleted: boolean;
  message_id: number;
};

export type ConversationUnreadSummary = {
  role_id: number;
  chapter_id: number;
  lineage_id: string | null;
  latest_visible_history_id: number;
  last_read_history_id: number;
  unread_count: number;
};

export const chatApi = {
  fetchHistory(
    roleId: number,
    beforeId?: number,
    backendPath?: string,
    chapterId?: number,
    afterId?: number,
    limit = 20,
    requestScope?: SessionBoundRequestOptions,
  ) {
    return request<HistoryMessage[]>("/chat/history", {
      method: "POST",
      backendPath,
      body: {
        role_id: roleId,
        limit,
        before_id: beforeId,
        after_id: afterId,
        chapter_id: chapterId,
      },
      ...requestScope,
    });
  },
  searchHistoryPage(roleId: number, query: string, backendPath: string | undefined, requestScope: SessionBoundRequestOptions, filters: ChatHistorySearchFilters & { upper_bound_id?: number } = {}) {
    return request<{ items: HistoryMessage[]; total: number; next_before_id: number | null; upper_bound_id: number }>("/chat/history/search", {
      method: "POST", backendPath, body: { role_id: roleId, query, ...filters, detailed: true }, ...requestScope,
    });
  },
  historyCalendar(roleId: number, month: string, backendPath: string | undefined, requestScope: SessionBoundRequestOptions) {
    return request<{ days: { date: string; count: number; first_message_id: number }[] }>("/chat/history/days", {
      method: "POST", backendPath, body: { role_id: roleId, month, detailed: true }, ...requestScope,
    });
  },
  historyAround(roleId: number, id: number, backendPath: string | undefined, requestScope: SessionBoundRequestOptions, chapterId?: number) {
    return request<HistoryMessage[]>("/chat/history", {
      method: "POST", backendPath, body: { role_id: roleId, around_id: id, chapter_id: chapterId }, ...requestScope,
    });
  },
  sendMessage(
    companionName: string,
    roleId: number,
    userInput: string,
    backendPath: string | undefined,
    chapterId: number | undefined,
    retry: { messageId: number; jobId: number } | undefined,
    { clientOperationId, ...requestScope }: ChatSendRequestOptions,
    replyTo?: QuotedMessage,
    messageType: "text" | "action" = "text",
    parts?: { type: "text" | "action"; text: string }[],
    replyOnPart?: number,
  ) {
    return request<ChatSendAck>("/chat/send", {
      method: "POST",
      backendPath,
      body: {
        client_operation_id: clientOperationId,
        companion_name: companionName,
        role_id: roleId,
        chapter_id: chapterId,
        user_input: userInput,
        message_type: messageType,
        reply_to_id: replyTo?.id ?? undefined,
        ...(parts && parts.length > 0 ? { parts } : {}),
        ...(replyOnPart !== undefined ? { reply_on_part: replyOnPart } : {}),
        retry_message_id: retry?.messageId,
        retry_job_id: retry?.jobId,
      },
      ...requestScope,
    });
  },
  sendSticker(
    companionName: string,
    roleId: number,
    stickerId: number,
    backendPath: string | undefined,
    chapterId: number | undefined,
    { clientOperationId, ...requestScope }: ChatSendRequestOptions,
    libraryScope?: "account" | "photo",
    photoUrls?: string[],
    caption?: string,
    replyTo?: QuotedMessage,
  ) {
    return request<ChatSendAck>("/chat/send", {
      method: "POST",
      backendPath,
      body: {
        client_operation_id: clientOperationId,
        companion_name: companionName,
        role_id: roleId,
        chapter_id: chapterId,
        reply_to_id: replyTo?.id ?? undefined,
        ...(libraryScope === "photo" ? { photo_urls: photoUrls, user_input: caption }
          : libraryScope === "account" ? { user_sticker_id: stickerId } : { sticker_id: stickerId }),
      },
      ...requestScope,
    });
  },
  // 刷新/重连后读取当前章节仍活动的表达身份与分段进度。
  fetchActiveReply({
    roleId,
    chapterId,
    expectedSessionId,
    signal,
    backendPath,
  }: {
    roleId: number;
    chapterId?: number;
    expectedSessionId: string;
    signal?: AbortSignal;
    backendPath?: string;
  }) {
    return request<ChatActiveReplyAck>("/chat/active-reply", {
      method: "POST",
      backendPath,
      body: { role_id: roleId, chapter_id: chapterId },
      expectedSessionId,
      signal,
    });
  },
  // 停止该角色在当前章节里正在生成的回复。
  stopReply({
    roleId,
    chapterId,
    jobId,
    expectedSessionId,
    signal,
    backendPath,
  }: {
    roleId: number;
    chapterId: number;
    /** 点击时认定的表达身份：服务端只取消这一版，不再搜索更新的任务。 */
    jobId?: number;
    expectedSessionId: string;
    signal?: AbortSignal;
    backendPath?: string;
  }) {
    return request<ChatStopAck>("/chat/stop", {
      method: "POST",
      backendPath,
      body: { role_id: roleId, chapter_id: chapterId, job_id: jobId },
      expectedSessionId,
      signal,
    });
  },
  // 跨设备输入信号：短时提示，不是模型生成状态。
  sendTyping({
    roleId,
    chapterId,
    state,
    expectedSessionId,
    signal,
    backendPath,
  }: {
    roleId: number;
    chapterId: number;
    state: ChatInputTypingState;
    expectedSessionId: string;
    signal?: AbortSignal;
    backendPath?: string;
  }) {
    return request<ChatTypingAck>("/chat/typing", {
      method: "POST",
      backendPath,
      body: { role_id: roleId, chapter_id: chapterId, state },
      expectedSessionId,
      signal,
    });
  },
  fetchUnreadSummary(backendPath?: string, requestScope?: SessionBoundRequestOptions) {
    return request<ConversationUnreadSummary[]>("/chat/unread-summary", { method: "GET", backendPath, ...requestScope });
  },
  advanceReadCursor(
    roleId: number,
    chapterId: number,
    lastReadHistoryId: number,
    backendPath?: string,
    requestScope?: SessionBoundRequestOptions,
  ) {
    return request<Pick<ConversationUnreadSummary, "role_id" | "chapter_id" | "lineage_id" | "last_read_history_id">>(
      "/chat/read-cursor",
      {
        method: "POST",
        backendPath,
        body: { role_id: roleId, chapter_id: chapterId, last_read_history_id: lastReadHistoryId },
        ...requestScope,
      },
    );
  },
  deleteFailedMessage(
    roleId: number,
    messageId: number,
    backendPath?: string,
    requestScope?: SessionBoundRequestOptions,
  ) {
    return request<DeleteFailedMessageResult>("/chat/message/delete-failed", {
      method: "POST",
      backendPath,
      body: { role_id: roleId, message_id: messageId },
      ...requestScope,
    });
  },
  async fetchRolePresenceStatus(roleId: number, backendPath?: string, requestScope?: SessionBoundRequestOptions): Promise<RolePresenceApiStatus | null> {
    const query = `role_id=${encodeURIComponent(String(roleId))}`;
    for (const path of [`/proactive/status?${query}`, `/schedule/today?${query}`]) {
      if (requestScope?.signal?.aborted) return null;
      try {
        const result = await request<RolePresenceApiStatus>(path, {
          method: "GET",
          backendPath,
          ...requestScope,
        });
        // 日程生成状态不代表角色在线状态，只读取当前活动。
        return path.startsWith("/schedule/")
          ? result?.current ? { ...result.current, role_id: result.role_id } : null
          : result;
      } catch {
        if (requestScope?.signal?.aborted) return null;
        // Presence is an enhancement surface: missing sprint endpoints, 404s, or
        // transient failures must not block the chat page.
      }
    }
    return null;
  },
};

// ========== 记忆相关 API ==========
