import type {
  HistoryMessage,
  ProactiveFeedbackCapabilities,
} from "~/lib/api";
import type { Message, MessageMetadata } from "~/stores/chatStore";

export const mapHistoryToMessages = (history: HistoryMessage[]): Message[] =>
  history.map((item) => ({
    id: String(item.id),
    ...(item.message_cursor === undefined ? {} : {
      messageCursor: item.message_cursor,
      messagePart: item.message_part,
    }),
    clientOperationId: item.client_operation_id,
    role: item.role === "user" ? "user" : "assistant",
    content: item.message,
    messageType: item.message_type === "action" ? "action" : "text",
    interactionMode: item.interaction_mode ?? undefined,
    replyTo: item.reply_to ?? undefined,
    replyErrorCode: item.reply_error_code,
    timestamp: item.timestamp,
    roleReadAt: typeof item.role_read_at === "number" && Number.isFinite(item.role_read_at) && item.role_read_at > 0 ? item.role_read_at : undefined,
    deliveryState: item.delivery_state === "failed" ? "failed" : "sent",
    jobId: typeof item.humanized_reply_job_id === "number"
      ? item.humanized_reply_job_id
      : typeof item.job_id === "number"
        ? item.job_id
        : undefined,
    chapterId: typeof item.chapter_id === "number" ? item.chapter_id : undefined,
    proactiveEventId: typeof item.proactive_event_id === "number" ? item.proactive_event_id : undefined,
    source: item.source === "proactive_contact" || item.source === "proactive" ? "proactive_contact" : "history",
    metadata: item.metadata as MessageMetadata | undefined,
    stickerType: item.sticker_type === "role_sticker" ? "role_sticker" : undefined,
    stickerMetadata: item.sticker_metadata ?? undefined,
  }));

export function sameProactiveFeedbackCapabilities(
  left?: ProactiveFeedbackCapabilities,
  right?: ProactiveFeedbackCapabilities,
): boolean {
  const keys: (keyof ProactiveFeedbackCapabilities)[] = [
    "less_like_this",
    "suppress_source",
    "reduce_today",
    "pause",
  ];
  return keys.every((key) => left?.[key] === right?.[key]);
}

// 生成缓存 key
export const getCacheKey = (
  roleId: number,
  beforeId: number | undefined,
  chapterId: number | undefined,
  accountSessionKey: string,
) => `chat:${roleId}:chapter:${chapterId ?? "active"}:${beforeId ?? "latest"}:scope:${encodeURIComponent(accountSessionKey)}`;

export function indexLocalSends(messages: Message[]): Map<string, Message> {
  const byOperation = new Map<string, Message>();
  for (const message of messages) {
    if (message.role === "user" && message.clientOperationId && !/^\d+$/.test(message.id)) {
      byOperation.set(message.clientOperationId, message);
    }
  }
  return byOperation;
}

export function sortChatTranscript(messages: Message[]): Message[] {
  const numeric = messages.filter((message) => /^\d+$/.test(message.id));
  numeric.sort((left, right) =>
    (left.messageCursor ?? 0) - (right.messageCursor ?? 0)
    || (left.messagePart ?? 0) - (right.messagePart ?? 0)
    || Number(left.id) - Number(right.id));
  return [...numeric, ...messages.filter((message) => !/^\d+$/.test(message.id))];
}

export function mergeFreshHistoryWithConcurrentMessages(
  fresh: Message[],
  requestBaselineIds: Set<string>,
  live: Message[],
): Message[] {
  const byId = new Map(fresh.map((message) => [message.id, message]));
  const byOperation = new Map(fresh.filter((message) => message.clientOperationId)
    .map((message) => [message.clientOperationId, message.id]));
  const latestFreshNumericId = fresh.reduce((latest, message) => {
    if (!/^\d+$/.test(message.id)) return latest;
    return Math.max(latest, Number(message.id));
  }, 0);
  for (const message of live) {
    const durableId = message.clientOperationId && !/^\d+$/.test(message.id)
      ? byOperation.get(message.clientOperationId) : undefined;
    if (durableId) {
      const durable = byId.get(durableId);
      if (durable && message.renderKey) byId.set(durableId, { ...durable, renderKey: message.renderKey });
      continue;
    }
    let freshMessage = byId.get(message.id);
    if (freshMessage?.role === "user" && message.roleReadAt && !freshMessage.roleReadAt) {
      freshMessage = { ...freshMessage, roleReadAt: message.roleReadAt };
      byId.set(message.id, freshMessage);
    }
    if (freshMessage && message.renderKey) byId.set(message.id, { ...freshMessage, renderKey: message.renderKey });
    // 同一持久消息的历史快照可能早于 queued ack，缺省 job 字段不应抹掉已确认关联。
    // 明确返回的任务和投递状态仍由历史响应决定。
    if (freshMessage?.role === "user" && message.role === "user"
      && typeof message.jobId === "number" && Number.isSafeInteger(message.jobId) && message.jobId > 0
      && !(typeof freshMessage.jobId === "number" && Number.isSafeInteger(freshMessage.jobId) && freshMessage.jobId > 0)
      && (freshMessage.chapterId === undefined || message.chapterId === undefined || freshMessage.chapterId === message.chapterId)) {
      byId.set(message.id, { ...freshMessage, ...(message.renderKey ? { renderKey: message.renderKey } : {}), jobId: message.jobId });
    }
    const arrivedDuringRequest = !requestBaselineIds.has(message.id);
    const isPendingSend = message.isOptimistic || message.deliveryState === "sending";
    const numericId = /^\d+$/.test(message.id) ? Number(message.id) : 0;
    // 未落库的失败发送属于当前视图的本地草稿，历史刷新不能移除其重试入口。
    const isLocalFailure = numericId === 0 && message.role === "user" && message.deliveryState === "failed";
    // A POST acknowledgement and an SSE reply both carry durable history ids.
    // A same-view latest-page request can still return an older snapshot when
    // it overlaps the commit that produced those facts. Preserve only that
    // newer live tail; older cached/history rows remain governed by `fresh`.
    const isDurableLiveTail = numericId > latestFreshNumericId && (
      (message.role === "user"
        && !message.isOptimistic
        && message.deliveryState === "sent"
        && typeof message.jobId === "number")
      || (message.role === "assistant"
        && (message.source === "humanized_reply" || message.source === "proactive_contact"))
    );
    if ((arrivedDuringRequest || isPendingSend || isDurableLiveTail || isLocalFailure) && !byId.has(message.id)) {
      byId.set(message.id, message);
    }
  }
  return sortChatTranscript(Array.from(byId.values()));
}
