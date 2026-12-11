// 日程 / 日历领域 API 与类型。
// 原属 lib/api/chat.ts，按职责迁出以控制单文件行数；经 lib/api.ts 桶文件继续对外导出。
import { request } from "./core";

export type ScheduleBlock = {
  start: string;
  end: string;
  activity: string;
  activity_type: "sleep" | "school" | "work" | "commute" | "meal" | "personal" | "social" | "leisure" | "appointment" | "travel" | "health" | "study" | "household" | "unknown";
  interruptibility: "free" | "delayed" | "blocked" | "unknown";
  note: string;
  commitment_ref: string | null;
};

export type TodaySchedule = {
  role_id: number;
  schedule_date: string;
  timezone_name: string;
  status: "pending" | "ready" | "retrying" | "unavailable" | "superseded";
  generation_version: number;
  attempt_count: number;
  next_retry_at: number | null;
  failure_class: string | null;
  failure_reason: string | null;
  error_code: string | null;
  provenance: {
    provider: string | null;
    model: string | null;
    prompt_version: string;
  };
  source: string;
  generated_at: number | null;
  current_index: number | null;
  current: ScheduleBlock | null;
  blocks: ScheduleBlock[];
};

export type RoleCalendarEntry = {
  id: number | null;
  entry_key: string;
  entry_kind: "life_phase" | "recurring_routine" | "calendar_event";
  title: string;
  start_date: string;
  end_date: string;
  start_time: string | null;
  end_time: string | null;
  activity_type: ScheduleBlock["activity_type"];
  constraint_level: "soft" | "hard";
  status: "tentative" | "confirmed" | "completed";
  calendar_ref: string;
  weekdays?: number[];
  note?: string;
};

export type RoleCalendarMonthDay = {
  date: string;
  entries: RoleCalendarEntry[];
};

export type RoleCalendarMonth = {
  role_id: number;
  month: string;
  today: string;
  timezone_name: string;
  status: "missing" | "pending" | "ready" | "retrying" | "unavailable" | "superseded";
  generation_version: number;
  current_phase: RoleCalendarEntry | null;
  days: RoleCalendarMonthDay[];
};

export type RoleCalendarDay = {
  role_id: number;
  date: string;
  timezone_name: string;
  entries: RoleCalendarEntry[];
  schedule: TodaySchedule | null;
};

export const scheduleApi = {
  setSharedBackground(roleId: number, enabled: boolean, backendPath?: string) {
    return request<{ enabled: boolean }>("/schedule/role/background", {
      method: "POST", backendPath, body: { role_id: roleId, enabled },
    });
  },
  fetchToday(roleId: number, backendPath?: string, signal?: AbortSignal) {
    const query = `role_id=${encodeURIComponent(String(roleId))}`;
    return request<TodaySchedule>(`/schedule/today?${query}`, {
      method: "GET",
      backendPath,
      signal,
    });
  },
  fetchCalendar(roleId: number, month: string, backendPath?: string, signal?: AbortSignal) {
    const query = new URLSearchParams({
      role_id: String(roleId),
      month,
    });
    return request<RoleCalendarMonth>(`/schedule/calendar?${query}`, {
      method: "GET",
      backendPath,
      signal,
    });
  },
  ensureToday(roleId: number, backendPath?: string, signal?: AbortSignal) {
    return request<TodaySchedule>("/schedule/today/ensure", {
      method: "POST",
      backendPath,
      signal,
      body: { role_id: roleId },
    });
  },
  ensureCalendar(roleId: number, month: string, backendPath?: string, signal?: AbortSignal) {
    return request<Pick<RoleCalendarMonth, "role_id" | "month" | "timezone_name" | "status" | "generation_version">>(
      "/schedule/calendar/ensure",
      {
        method: "POST",
        backendPath,
        signal,
        body: { role_id: roleId, month },
      },
    );
  },
  fetchDay(roleId: number, date: string, backendPath?: string) {
    const query = new URLSearchParams({
      role_id: String(roleId),
      date,
    });
    return request<RoleCalendarDay>(`/schedule/day?${query}`, {
      method: "GET",
      backendPath,
    });
  },
};
