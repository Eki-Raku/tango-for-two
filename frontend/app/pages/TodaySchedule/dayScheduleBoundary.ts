import type { TodaySchedule } from "~/lib/api";
import { zonedCalendarParts } from "~/lib/zoned-calendar";
import { selectDayScheduleFocus } from "./roleDayScheduleModel";

const DAY_MS = 86_400_000;

function roleWallTime(timestamp: number, timezone: string): number {
  const { year, month, day, hour, minute, second } = zonedCalendarParts(timestamp, timezone);
  return Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
}

function roleOffset(timestamp: number, timezone: string): number {
  return roleWallTime(timestamp, timezone) - Math.floor(timestamp / 1000) * 1000;
}

// 在快照有效窗口内计算偏移跳变；只做纯计算，不另设轮询或定时器。
function offsetBoundary(timezone: string, from: number, until: number): number | null {
  if (from >= until || roleOffset(from, timezone) === roleOffset(until, timezone)) return null;
  const offset = roleOffset(from, timezone);
  let lower = Math.floor(from / 1000), upper = Math.ceil(until / 1000);
  while (upper - lower > 1) {
    const middle = Math.floor((lower + upper) / 2);
    if (roleOffset(middle * 1000, timezone) === offset) lower = middle;
    else upper = middle;
  }
  return upper * 1000;
}

// 只换算服务端已选时段的边界，不在客户端选取“当前项”。
function roleInstant(wallTime: number, timezone: string, reference: number, edge: "start" | "end" = "end"): number {
  const offsets = new Set([-DAY_MS, 0, DAY_MS].map(delta => {
    const sample = wallTime + delta;
    return roleWallTime(sample, timezone) - sample;
  }));
  const candidates = [...offsets].map(offset => wallTime - offset).sort((a, b) => a - b);
  const matches = candidates.filter(candidate => roleWallTime(candidate, timezone) === wallTime);
  if (matches.length) {
    // 折返的时段按本次响应观察时间选择对应的边界，随后固定到下一次响应。
    const fold = matches.find(candidate => roleOffset(candidate, timezone) === roleOffset(reference, timezone));
    if (fold !== undefined) return fold;
    return edge === "start"
      ? matches.filter(candidate => candidate <= reference).at(-1) ?? matches[0]
      : matches.find(candidate => candidate >= reference) ?? matches.at(-1)!;
  }
  // 跳时导致本地时刻不存在：在跳变处失效，而不是延后一个偏移差。
  let lower = candidates[0], upper = candidates.at(-1)!;
  while (upper - lower > 1) {
    const middle = Math.floor((lower + upper) / 2);
    if (roleWallTime(middle, timezone) >= wallTime) upper = middle;
    else lower = middle;
  }
  return upper;
}

export function dayScheduleBounds(schedule: TodaySchedule | null, observedAt = 0) {
  if (!schedule?.schedule_date || !schedule.timezone_name) return null;
  try {
    const day = Date.parse(`${schedule.schedule_date}T00:00:00Z`);
    if (!Number.isFinite(day)) return null;
    const instant = (clock: string, edge: "start" | "end") => {
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(clock)) return null;
      const [hour, minute] = clock.split(":").map(Number);
      return roleInstant(day + (hour * 60 + minute) * 60_000, schedule.timezone_name, observedAt, edge);
    };
    const current = selectDayScheduleFocus(schedule).current;
    const midnight = roleInstant(day + DAY_MS, schedule.timezone_name, observedAt);
    const dayStart = roleInstant(day, schedule.timezone_name, observedAt, "start");
    const end = Math.min(current ? instant(current.end, "end") ?? midnight : midnight, midnight);
    const change = offsetBoundary(schedule.timezone_name, Math.max(observedAt, dayStart), end);
    return {
      start: current ? instant(current.start, "start") : dayStart,
      expires: Math.min(end, change ?? end),
      timezone: schedule.timezone_name,
      offset: roleOffset(observedAt, schedule.timezone_name),
    };
  } catch {
    return null;
  }
}

export function dayScheduleBoundsExpired(bounds: ReturnType<typeof dayScheduleBounds>, now: number): boolean {
  return bounds !== null && (now >= bounds.expires || (bounds.start !== null && now < bounds.start)
    || dayScheduleOffsetChanged(bounds, now));
}

export function dayScheduleOffsetChanged(bounds: ReturnType<typeof dayScheduleBounds>, now: number): boolean {
  return bounds !== null && roleOffset(now, bounds.timezone) !== bounds.offset;
}

export function nextRoleMidnight(timezone: string, now: number): number | null {
  try {
    const wall = roleWallTime(now, timezone);
    const date = new Date(wall);
    return roleInstant(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1), timezone, now);
  } catch {
    return null;
  }
}

export function nextRoleOffsetChange(timezone: string, now: number): number | null {
  const midnight = nextRoleMidnight(timezone, now);
  return midnight === null ? null : offsetBoundary(timezone, now, midnight);
}
