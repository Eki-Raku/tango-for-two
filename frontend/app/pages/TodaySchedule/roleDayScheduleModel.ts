import type { TodaySchedule } from "~/lib/api";
import { zonedCalendarDate } from "~/lib/zoned-calendar";

export function scheduleDateLabel(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  return `${match[1]}年${Number(match[2])}月${Number(match[3])}日`;
}

// 只判定日程日期是否过期；当前时段仍完全采用服务端 current/current_index。
export function scheduleDayExpired(schedule: TodaySchedule | null, now: Date): boolean {
  if (!schedule?.schedule_date || !schedule.timezone_name) return false;
  try {
    return schedule.schedule_date !== zonedCalendarDate(now, schedule.timezone_name);
  } catch {
    return true;
  }
}

export function selectDayScheduleFocus(schedule: TodaySchedule | null) {
  const index = schedule?.current_index;
  if (schedule?.status !== "ready" || index == null || !Number.isInteger(index)
    || index < 0 || index >= schedule.blocks.length) {
    return { currentIndex: null, current: null, next: null };
  }
  return {
    currentIndex: index,
    current: schedule.current ?? schedule.blocks[index],
    next: schedule.blocks.slice(index + 1).find((block) => block.activity_type !== "unknown") ?? null,
  };
}

export function resolveAutonomousLifeState(
  roleItem: { shared?: boolean; background_enabled?: boolean; archived_at?: string | null } | undefined,
  schedule: Pick<TodaySchedule, "source"> | null,
): { shared: boolean; enabled: boolean | null; archived: boolean } {
  const archived = Boolean(roleItem?.archived_at);
  const enabledFromRole = typeof roleItem?.background_enabled === "boolean" ? roleItem.background_enabled : null;
  const enabledFromSchedule = schedule?.source === "shared"
    ? true
    : schedule?.source === "shared_paused"
      ? false
      : null;
  const shared = Boolean(
    roleItem?.shared
    || enabledFromRole !== null
    || enabledFromSchedule !== null,
  );
  return {
    shared,
    enabled: enabledFromRole ?? enabledFromSchedule,
    archived,
  };
}
