import type { RoleCalendarMonth } from "~/lib/api/schedule";

export function calendarMonthLabel(month: string): string {
  const [year, number] = month.split("-");
  return `${year}年${Number(number)}月`;
}

export function calendarStatusLabel(calendar: RoleCalendarMonth | null, month: string, loading: boolean, error = ""): string {
  const date = calendarMonthLabel(month);
  if (!calendar || calendar.month !== month) return `${date}${error && !loading ? "计划读取失败" : "正在读取计划"}`;
  const states = {
    missing: "暂无计划",
    pending: "正在规划",
    retrying: "正在重新规划",
    unavailable: "计划暂不可用",
    superseded: "计划已更新",
    ready: calendar.current_phase?.title || "日常节奏",
  };
  return `${date}${states[calendar.status]}`;
}

export function calendarEmptyLabel(calendar: RoleCalendarMonth | null, month: string, loading: boolean, error = ""): string {
  return calendar?.month === month && calendar.status === "ready"
    ? `${calendarMonthLabel(month)}没有额外计划`
    : calendarStatusLabel(calendar, month, loading, error);
}
