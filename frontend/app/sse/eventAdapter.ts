import type {
  AdaptedSseEvent,
  RawSseEvent,
  SseEventPayload,
} from "./eventTypes";

function asRecord(value: unknown): SseEventPayload | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as SseEventPayload
    : null;
}

function asOptionalString(value: unknown): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || undefined;
}

function asOptionalNumber(value: unknown): number | undefined {
  const numeric = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(numeric)) return undefined;
  return numeric > 10_000_000_000 ? numeric / 1000 : numeric;
}

export function adaptSseEvent(event: RawSseEvent): AdaptedSseEvent | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(event.data);
  } catch {
    return null;
  }
  const raw = asRecord(decoded);
  if (!raw || raw.schema_version !== 2) return null;
  const payload = asRecord(raw.payload);
  const eventType = asOptionalString(raw.event_type);
  if (!payload || !eventType) return null;

  return {
    eventType,
    eventId: asOptionalString(raw.event_id) || asOptionalString(event.id),
    occurredAt: asOptionalNumber(raw.occurred_at),
    accountId: asOptionalString(raw.account_id),
    payload,
  };
}
