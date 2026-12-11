import { adaptSseEvent } from "../sse/eventAdapter";
import { SSE_EVENT_TYPES, type RawSseEvent } from "../sse/eventTypes";

type RoutingContext = {
  accountId: string;
  chatAllowed: boolean;
  chatOpen: boolean;
  roleId: number;
  conversation?: { chapterId: number; lineageId: string | null } | null;
};

const positiveId = (value: unknown): number | undefined => {
  if (typeof value !== "number" && typeof value !== "string") return undefined;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
};

export function accountRealtimeRoute(raw: RawSseEvent, context: RoutingContext) {
  const event = adaptSseEvent(raw);
  if (!event || event.accountId !== context.accountId) return null;
  const payload: Record<string, unknown> = {
    ...event.payload,
    ...(event.eventId ? { _sse_event_id: event.eventId } : {}),
    ...(event.occurredAt !== undefined && event.payload.timestamp === undefined ? { timestamp: event.occurredAt } : {}),
  };
  const roleId = positiveId(payload.role_id);
  if (!roleId) return null;
  if (event.eventType === SSE_EVENT_TYPES.worldStateChanged) {
    return { kind: "world" as const, detail: { roleId,
      kinds: Array.isArray(payload.kinds) ? payload.kinds.map(String) : [],
      dates: Array.isArray(payload.dates) ? payload.dates.map(String) : [], reason: String(payload.reason || ""),
    } };
  }
  if (!context.chatAllowed) return null;
  const chapterId = positiveId(payload.chapter_id);
  const lineageId = typeof payload.lineage_id === "string" ? payload.lineage_id.trim() : "";
  if (!chapterId || !lineageId) return null;
  const isCurrentConversation = context.chatOpen && context.roleId === roleId
    && context.conversation?.chapterId === chapterId
    && (!context.conversation.lineageId || context.conversation.lineageId === lineageId);
  const address = { roleId, chapterId, lineageId, payload };
  switch (event.eventType) {
    case SSE_EVENT_TYPES.chatReply:
    case SSE_EVENT_TYPES.humanizedReply:
    case SSE_EVENT_TYPES.humanizedReplyPart:
    case SSE_EVENT_TYPES.proactiveMessage: {
      const proactive = event.eventType === SSE_EVENT_TYPES.proactiveMessage;
      const body = proactive ? payload.message || payload.content : payload.content || payload.message;
      return { ...address, kind: "delivery" as const, proactive, isCurrentConversation,
        historyId: positiveId(payload.history_id), eventId: String(payload._sse_event_id || payload.event_id || ""),
        notificationBody: !proactive && payload.message_type === "action" ? "" : String(body || "").trim(),
      };
    }
    case SSE_EVENT_TYPES.humanizedReplyTyping:
    case SSE_EVENT_TYPES.humanizedReplyFailed:
    case SSE_EVENT_TYPES.humanizedReplyStopped:
    case SSE_EVENT_TYPES.humanizedReplySilenced:
    case SSE_EVENT_TYPES.humanizedInputTyping:
      return isCurrentConversation ? { ...address, kind: "chat" as const, type: event.eventType } : null;
    default:
      return null;
  }
}
