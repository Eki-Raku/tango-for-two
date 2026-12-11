export const SSE_EVENT_TYPES = {
  chatReply: "chat_reply",
  proactiveMessage: "proactive_message",
  humanizedReply: "humanized_reply",
  humanizedReplyPart: "humanized_reply_part",
  humanizedReplyTyping: "humanized_reply_typing",
  humanizedReplyFailed: "humanized_reply_failed",
  humanizedReplyStopped: "humanized_reply_stopped",
  humanizedReplySilenced: "humanized_reply_silenced",
  humanizedInputTyping: "humanized_input_typing",
  worldStateChanged: "world_state_changed",
  channelEvent: "channel_event",
  channelMessage: "channel_message",
} as const;

export type KnownSseEventType = typeof SSE_EVENT_TYPES[keyof typeof SSE_EVENT_TYPES];
export type SseEventType = KnownSseEventType | (string & {});
export type SseEventPayload = Record<string, unknown>;

export type SseEventEnvelopeV2<TPayload extends SseEventPayload = SseEventPayload> = {
  event_type: SseEventType;
  schema_version: 2;
  event_id: string;
  occurred_at: number;
  account_id: string;
  payload: TPayload;
};

export type ChatReplyEventPayload = SseEventPayload & {
  role_id?: number | string;
  history_id?: number;
  content?: string;
  message?: string;
};

export type HumanizedReplyEventPayload = ChatReplyEventPayload & {
  job_id?: number | string;
  part_index?: number;
  part_count?: number;
};

export type TypingEventPayload = SseEventPayload & {
  role_id?: number | string;
  job_id?: number | string;
};

export type FailureEventPayload = TypingEventPayload & {
  source_message_ids?: number[];
};

export type StoppedEventPayload = TypingEventPayload & {
  stopped_parts?: number;
  reason?: string;
};

/** 跨设备短时输入信号：无内容，带过期时间。 */
export type InputTypingEventPayload = SseEventPayload & {
  role_id?: number | string;
  chapter_id?: number | string | null;
  lineage_id?: string | null;
  state?: string;
  expires_at?: number | string | null;
};

export type ProactiveEventPayload = ChatReplyEventPayload & {
  proactive_event_id?: number;
  source?: string;
};

export type ChannelEventPayload = SseEventPayload & {
  channel?: string;
  channel_key?: string;
  message_id?: string | number;
};

export type AdaptedSseEvent<TPayload extends SseEventPayload = SseEventPayload> = {
  eventType: SseEventType;
  eventId?: string;
  occurredAt?: number;
  accountId?: string;
  payload: TPayload;
};

export type RawSseEvent = {
  event?: string;
  id?: string;
  data: string;
};
