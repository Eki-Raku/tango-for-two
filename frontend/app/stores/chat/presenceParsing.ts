import { businessNow } from "~/lib/business-clock";
import type { QueuedChatAck, RolePresenceApiStatus } from "~/lib/api";

export type RolePresenceKind = "available" | "delayed" | "blocked" | "sleeping" | "typing" | "unknown";

export type RolePresence = {
  kind: RolePresenceKind;
  label: string;
  detail?: string;
  until?: number;
  source: "fallback" | "queued_ack" | "sse" | "proactive" | "status_api";
  updatedAt: number;
};

/** 未收到当前日程时只说明可以发消息，不能据此断言角色空闲。 */
export function makeAvailablePresence(label = "可以发消息", source: RolePresence["source"] = "fallback"): RolePresence {
  return {
    kind: "available",
    label,
    source,
    updatedAt: Date.now(),
  };
}

/** 生成“正在输入”presence；until 为 epoch 秒，供短时输入信号过期使用。 */
export function makeTypingPresence(source: RolePresence["source"], until?: number): RolePresence {
  return {
    kind: "typing",
    label: "正在输入...",
    until,
    source,
    updatedAt: Date.now(),
  };
}

export function coerceEpochSeconds(value: unknown): number | undefined {
  const numeric = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(numeric) || numeric <= 0) return undefined;
  return numeric > 10_000_000_000 ? numeric / 1000 : numeric;
}

export function formatPresenceUntil(until?: number, displayTimezone = "Asia/Shanghai"): string | undefined {
  if (!until) return undefined;
  const now = businessNow();
  if (until - now / 1000 <= 45) return undefined;
  let timeZone = displayTimezone;
  try {
    new Intl.DateTimeFormat("zh-CN", { timeZone }).format(now);
  } catch {
    timeZone = "Asia/Shanghai";
  }
  const options = { timeZone, hourCycle: "h23" as const };
  const date = new Date(until * 1000);
  const sameDay = date.toLocaleDateString("zh-CN", options)
    === new Date(now).toLocaleDateString("zh-CN", options);
  const clock = date.toLocaleTimeString("zh-CN", {
    ...options, hour: "2-digit", minute: "2-digit",
  });
  const day = sameDay ? "" : `${date.toLocaleDateString("zh-CN", options)} `;
  return `预计 ${day}${clock} 后看到`;
}

export function asStatusRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function readStringField(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

export function mergePresenceStatusRecord(payload: RolePresenceApiStatus | null): Record<string, unknown> | null {
  const root = asStatusRecord(payload);
  if (!root) return null;
  const current = asStatusRecord(root.current);
  const activeBlock = asStatusRecord(root.active_block);
  if (current && activeBlock) return { ...root, ...activeBlock, ...current };
  if (current) return { ...root, ...current };
  if (activeBlock) return { ...root, ...activeBlock };
  return root;
}

export function normalizeStatusKind(record: Record<string, unknown>): RolePresenceKind {
  const availability = readStringField(record, ["kind", "status", "state", "availability", "interruptibility"]).toLowerCase();
  // 后端明确空闲或延后时，活动中的“睡前”等词不改变聊天可用性。
  if (/^(available|free|空闲|有空)$/.test(availability)) return "available";
  if (/^(delayed|busy|deferred|later)$/.test(availability)) return "delayed";

  const statusText = [
    readStringField(record, ["kind", "status", "state", "availability"]),
    readStringField(record, ["interruptibility"]),
    readStringField(record, ["activity", "label", "reason"]),
  ].join(" ").toLowerCase();

  if (/typing|输入/.test(statusText)) return "typing";
  if (/sleep|quiet|rest|睡|休息|休眠|晚安/.test(statusText)) return "sleeping";
  if (/blocked|dnd|do_not_disturb|unavailable|不可打扰|不方便/.test(statusText)) return "blocked";
  if (/delay|busy|defer|later|忙|上课|开会|稍后/.test(statusText)) return "delayed";
  if (/available|free|空闲|有空/.test(statusText)) return "available";
  return "unknown";
}

export function formatActivityStatus(activity: string, suffix: string): string {
  const normalized = activity.replace(/^正在/, "").trim();
  return normalized ? `正在${normalized}${suffix}` : "";
}

export function presenceFromStatusApi(payload: RolePresenceApiStatus | null): RolePresence {
  const record = mergePresenceStatusRecord(payload) || {};

  const kind = normalizeStatusKind(record);
  const explicitLabel = readStringField(record, ["label", "display_label"]);
  const activity = readStringField(record, ["activity", "activity_label", "title"]);
  const until = coerceEpochSeconds(record.until_ts)
    || coerceEpochSeconds(record.end_ts)
    || coerceEpochSeconds(record.next_available_at);
  const explicitDetail = readStringField(record, ["detail", "description", "note"]);
  const detail = explicitDetail || formatPresenceUntil(until);
  const label = explicitLabel || (() => {
    if (kind === "unknown") return "当前状态待确认";
    if (kind === "typing") return "正在输入...";
    if (kind === "sleeping") return "已经休息了";
    if (kind === "blocked") return formatActivityStatus(activity, "") || "现在不太方便回复";
    if (kind === "delayed") return formatActivityStatus(activity, "，可能晚点看到") || "可能晚点看到";
    return "现在有空";
  })();

  return {
    kind,
    label,
    detail,
    until,
    source: "status_api",
    updatedAt: Date.now(),
  };
}

export function readActivityText(activity: QueuedChatAck["activity"]): string {
  if (!activity) return "";
  return String(activity.label || activity.activity || "").trim();
}

export function readActivityReason(activity: QueuedChatAck["activity"]): string {
  if (!activity) return "";
  return String(activity.reason || "").trim();
}

export function readActivityInterruptibility(activity: QueuedChatAck["activity"]): string {
  if (!activity) return "";
  return String(activity.interruptibility || "").trim().toLowerCase();
}

export function isSleepLikeActivity(label: string, reason: string): boolean {
  return reason === "quiet_hours_deferred" || /睡|休息|休眠|晚安|不可打扰/.test(label);
}

export function presenceFromQueuedAck(ack: QueuedChatAck): RolePresence {
  const now = businessNow() / 1000;
  const quietUntil = coerceEpochSeconds(ack.quiet_deferred_until);
  const dueAt = coerceEpochSeconds(ack.generation_due_at);
  const activityLabel = readActivityText(ack.activity);
  const reason = readActivityReason(ack.activity);
  const interruptibility = readActivityInterruptibility(ack.activity);
  const until = quietUntil || (dueAt && dueAt - now > 90 ? dueAt : undefined);
  const detail = formatPresenceUntil(until);

  if (quietUntil && quietUntil - now > 45) {
    if (isSleepLikeActivity(activityLabel, reason)) {
      return {
        kind: "sleeping",
        label: "已经休息了",
        detail,
        until,
        source: "queued_ack",
        updatedAt: Date.now(),
      };
    }
    if (interruptibility === "blocked") {
      return {
        kind: "blocked",
        label: activityLabel ? `正在${activityLabel}` : "现在不太方便回复",
        detail,
        until,
        source: "queued_ack",
        updatedAt: Date.now(),
      };
    }
    return {
      kind: "delayed",
      label: activityLabel ? `正在${activityLabel}，可能晚点回` : "可能晚点回复",
      detail,
      until,
      source: "queued_ack",
      updatedAt: Date.now(),
    };
  }

  if (dueAt && dueAt - now > 90) {
    return {
      kind: "delayed",
      label: "稍后回复",
      detail,
      until,
      source: "queued_ack",
      updatedAt: Date.now(),
    };
  }

  return makeAvailablePresence("消息已收到", "queued_ack");
}
