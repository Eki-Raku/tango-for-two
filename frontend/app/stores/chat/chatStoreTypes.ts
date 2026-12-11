import type {
  ChatInputTypingState,
  ConversationUnreadSummary,
  ProactiveFeedbackCapabilities,
  RolePresenceApiStatus,
  RoleSticker,
  ChatImage,
  StickerMessageMetadata,
  QuotedMessage,
} from "~/lib/api";
import type { StoreError } from "../utils";
import type { RolePresence } from "./presenceParsing";

export type MessageDeliveryState = "sending" | "sent" | "failed";
export type HistoryLoadResult =
  | { status: "fresh_success"; latestHistoryId: number }
  | { status: "cache_only" | "failed" | "superseded" };
export type SendMessageResult = { ok: true; messageId: string } | { ok: false; quoteUnavailable?: boolean; retainedInChat?: boolean };
export type ConversationScope = { chapterId: number; lineageId: string | null; latestHistoryId: number };
export type UnreadSummaryHydrationToken = {
  requestGeneration: number;
  stateRevision: number;
  conversationViewGeneration?: number;
};

export type EventPoolMessageMetadata = {
  event_id?: string;
  status?: string;
  event_type?: string;
  title?: string;
  summary?: string;
  diagnostic?: Record<string, unknown>;
};

export type MessageMetadata = {
  event_pool?: EventPoolMessageMetadata;
  proactive_feedback?: ProactiveFeedbackCapabilities;
  proactive_reply_parts?: string[];
  [key: string]: unknown;
};

export interface Message {
  messageType?: "text" | "action";
  interactionMode?: "remote" | "scene";
  id: string;
  messageCursor?: number;
  messagePart?: number;
  role: "user" | "assistant";
  content: string;
  timestamp?: number;
  roleReadAt?: number;
  isOptimistic?: boolean;
  renderKey?: string;
  clientOperationId?: string;
  deliveryState?: MessageDeliveryState;
  jobId?: number;
  enqueueRejected?: boolean;
  replyErrorCode?: string;
  chapterId?: number;
  proactiveEventId?: number;
  source?: "history" | "humanized_reply" | "proactive" | "proactive_contact";
  receivedLive?: true;
  metadata?: MessageMetadata;
  stickerType?: "role_sticker";
  stickerMetadata?: StickerMessageMetadata;
  replyTo?: QuotedMessage;
}

export type RoleReadReceipt = { history_id: number; read_at: number };

export type HumanizedReplyPartEvent = {
  message_type?: "text" | "action";
  interaction_mode?: "remote" | "scene" | null;
  read_receipts?: RoleReadReceipt[];
  event_id?: string;
  _sse_event_id?: string;
  job_id: number | string;
  role_id: number | string;
  chapter_id?: number | string | null;
  lineage_id?: string | null;
  history_id?: number;
  part_id?: number;
  part_index: number;
  part_count?: number;
  content?: string;
  message?: string;
  timestamp?: number;
  source?: string;
  proactive_event_id?: number;
  metadata?: MessageMetadata;
  sticker_type?: "role_sticker" | null;
  sticker_metadata?: StickerMessageMetadata | null;
};

export type HumanizedReplyFailedEvent = {
  error_code?: string;
  event_id?: string;
  _sse_event_id?: string;
  job_id: number | string;
  role_id: number | string;
  chapter_id?: number | null;
  lineage_id?: string | null;
  source_message_ids?: number[];
  message?: string;
};

export type HumanizedReplyTypingEvent = {
  read_receipts?: RoleReadReceipt[];
  event_id?: string;
  _sse_event_id?: string;
  job_id: number | string;
  role_id: number | string;
  chapter_id?: number | null;
  lineage_id?: string | null;
};

/** 角色回复被停止 / 取消的终态事件：清掉该角色当前作用域的等待与输入态。 */
export type HumanizedReplyStoppedEvent = {
  event_id?: string;
  _sse_event_id?: string;
  job_id: number | string;
  role_id: number | string;
  chapter_id?: number | null;
  lineage_id?: string | null;
  stopped_parts?: number;
  reason?: string;
};

/** 角色这一轮主动沉默的终态：不是失败也不是停止，不产生气泡。 */
export type HumanizedReplySilencedEvent = {
  event_id?: string;
  _sse_event_id?: string;
  job_id: number | string;
  role_id: number | string;
  chapter_id?: number | null;
  lineage_id?: string | null;
  reason?: string;
};

/** 另一台设备 / 会话发来的短时输入信号（无内容，带过期时间与发送方会话）。 */
export type HumanizedInputTypingEvent = {
  event_id?: string;
  _sse_event_id?: string;
  role_id: number | string;
  chapter_id?: number | null;
  lineage_id?: string | null;
  state?: ChatInputTypingState | string;
  expires_at?: number | string | null;
  sender_session_id?: string | null;
};

export type ProactiveMessageEvent = {
  event_id?: string;
  _sse_event_id?: string;
  event_type?: string;
  role_id: number | string;
  chapter_id?: number | string | null;
  lineage_id?: string | null;
  history_id?: number;
  proactive_event_id?: number;
  message?: string;
  content?: string;
  timestamp?: number;
  source?: string;
  metadata?: MessageMetadata;
};

export interface ChatState {
  messages: Message[];
  hasMore: boolean;
  historyPageBeforeId: number | null;
  accountSessionKey: string;
  isBooting: boolean;
  loadedRoleId: number | null;
  requestedRoleId: number | null;
  loadedChapterId: number | null;
  requestedChapterId: number | null;
  refreshing: boolean;
  isSending: boolean;
  isAwaitingHumanizedReply: boolean;
  isLoadingMore: boolean;
  error: StoreError | null;
  pendingReplyJobIds: number[];
  typingJobIds: number[];
  rolePresence: RolePresence;
  /** 跨设备输入信号：作用域键 -> 过期时间（epoch 秒）。 */
  inputTypingByScope: Record<string, number>;
  unreadByRoleId: Record<number, number>;
  conversationScopeByRoleId: Record<number, ConversationScope>;
  draftByConversationKey: Record<string, string>;
  pageSize: number;
  loadHistory: (roleId: number, beforeId?: number, chapterId?: number) => Promise<HistoryLoadResult>;
  loadMore: (roleId: number, chapterId?: number) => Promise<void>;
  sendMessage: (companionName: string, roleId: number, content: string, chapterId?: number, replyTo?: QuotedMessage, messageType?: "text" | "action", actionContent?: string) => Promise<SendMessageResult>;
  sendSticker: (companionName: string, roleId: number, sticker: RoleSticker | ChatImage, chapterId?: number, replyTo?: QuotedMessage) => Promise<boolean | "quote-unavailable">;
  stopReply: (roleId: number, chapterId?: number, jobId?: number) => Promise<void>;
  publishTyping: (roleId: number, chapterId: number | undefined, state: ChatInputTypingState) => Promise<void>;
  appendHumanizedReplyPart: (roleId: number, payload: HumanizedReplyPartEvent, chapterId?: number) => void;
  markRoleTyping: (roleId: number, payload: HumanizedReplyTypingEvent, chapterId?: number) => void;
  markHumanizedReplyFailed: (roleId: number, payload: HumanizedReplyFailedEvent, chapterId?: number) => void;
  markHumanizedReplyStopped: (roleId: number, payload: HumanizedReplyStoppedEvent, chapterId?: number) => void;
  markHumanizedReplySilenced: (roleId: number, payload: HumanizedReplySilencedEvent, chapterId?: number) => void;
  clearInputTyping: (roleId: number) => void;
  applyInputTyping: (roleId: number, payload: HumanizedInputTypingEvent, chapterId?: number) => void;
  expireInputTyping: (roleId: number) => void;
  appendProactiveMessage: (roleId: number, payload: ProactiveMessageEvent, chapterId?: number) => void;
  setRealtimeEventScope: (backendPath: string, accountId: string, sessionId: string) => void;
  markRealtimeUnread: (roleId: number, eventId?: string, chapterId?: number, lineageId?: string | null, latestHistoryId?: number) => boolean;
  clearRealtimeUnread: (roleId: number) => void;
  beginUnreadSummaryHydration: () => UnreadSummaryHydrationToken;
  hydrateUnreadSummary: (summary: ConversationUnreadSummary[], token?: UnreadSummaryHydrationToken) => void;
  getConversationScope: (roleId: number) => ConversationScope | undefined;
  adoptRealtimeConversationLineage: (roleId: number, chapterId: number, lineageId: string, latestHistoryId?: number) => boolean;
  advanceReadCursorAfterFreshHistory: (roleId: number, chapterId: number | undefined, latestHistoryId: number) => Promise<void>;
  clearRealtimeScope: () => void;
  setConversationDraft: (key: string, value: string) => void;
  clearConversationDraft: (key: string) => void;
  migrateConversationDraft: (fromKey: string, toKey: string) => void;
  applyRolePresenceStatus: (payload: RolePresenceApiStatus | null) => void;
  reconcileHistory: (roleId: number, chapterId?: number) => Promise<void>;
  resolveStuckAwaiting: () => void;
  clearMessages: () => void;
  resetConversationScope: (roleId: number, chapterId: number, lineageId?: string | null) => void;
  hydrateActiveReply: (roleId: number, chapterId?: number) => Promise<void>;
  clearError: () => void;
  retryMessage: (roleId: number, messageId: string, companionName?: string, chapterId?: number) => Promise<void>;
  deleteFailedMessage: (roleId: number, messageId: string) => Promise<boolean | undefined>;
}

export type ChatStoreSet = (
  patch: Partial<ChatState> | ((state: ChatState) => Partial<ChatState>),
) => void;
export type ChatStoreGet = () => ChatState;
