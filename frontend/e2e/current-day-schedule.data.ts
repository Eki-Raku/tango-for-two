import type { ScheduleBlock, TodaySchedule } from "../app/lib/api/schedule";

function block(start: string, end: string, activity: string,
  activity_type: ScheduleBlock["activity_type"] = "personal",
  interruptibility: ScheduleBlock["interruptibility"] = "free"): ScheduleBlock {
  return { start, end, activity, activity_type, interruptibility, note: "", commitment_ref: null };
}

export const fixtureBlocks: ScheduleBlock[] = [
  block("00:00", "07:00", "休息", "sleep", "blocked"),
  block("07:00", "08:00", "早餐", "meal"),
  block("08:00", "09:00", "前往学校", "commute"),
  block("09:00", "10:00", "上午课程", "school", "delayed"),
  block("10:00", "11:00", "尚无记录", "unknown", "unknown"),
  block("11:00", "12:00", "尚无记录", "unknown", "unknown"),
  block("12:00", "13:00", "午餐", "meal"),
  block("13:00", "14:00", "图书馆阅读", "study", "delayed"),
  block("14:00", "15:00", "整理课堂笔记", "study", "delayed"),
  block("15:00", "16:00", "社团活动", "social"),
  block("16:00", "17:00", "回家", "commute"),
  block("17:00", "18:00", "晚餐", "meal"),
  block("18:00", "19:00", "练习钢琴", "leisure", "delayed"),
  block("19:00", "20:00", "散步", "health"),
  block("20:00", "21:00", "整理房间", "household"),
  block("21:00", "22:00", "读书", "leisure"),
  block("22:00", "24:00", "准备休息", "sleep", "blocked"),
];

export function fixtureSchedule(index = 3, overrides: Partial<TodaySchedule> = {}): TodaySchedule {
  return {
    role_id: 999, schedule_date: "2026-10-10", timezone_name: "Asia/Shanghai",
    status: "ready", generation_version: 1, attempt_count: 1, next_retry_at: null,
    failure_class: null, failure_reason: null, error_code: null,
    provenance: { provider: null, model: null, prompt_version: "isolated-fixture" },
    source: "synthetic", generated_at: null, current_index: index,
    current: fixtureBlocks[index] ?? null, blocks: fixtureBlocks, ...overrides,
  };
}

export function fixtureRollbackSchedule(index = 2): TodaySchedule {
  const blocks = [
    block("00:00", "01:00", "夜间休息", "sleep", "blocked"),
    block("01:00", "01:30", "重复小时计划"),
    block("01:30", "02:00", "回拨前计划"),
    block("02:00", "07:00", "夜间休息", "sleep", "blocked"),
    ...fixtureBlocks.slice(1),
  ];
  return fixtureSchedule(index, { schedule_date: "2026-11-01", timezone_name: "America/New_York",
    blocks, current: blocks[index] });
}

export type FixtureState = { schedule: TodaySchedule | null; loading: boolean; error: string; stale: boolean };

export function fixtureState(name: string): FixtureState {
  const state = { schedule: fixtureSchedule(), loading: false, error: "", stale: false };
  switch (name) {
    case "unknown": return { ...state, schedule: fixtureSchedule(4) };
    case "last": return { ...state, schedule: fixtureSchedule(fixtureBlocks.length - 1) };
    case "midnight": return { ...state, schedule: fixtureSchedule(0) };
    case "tokyo": return { ...state, schedule: fixtureSchedule(4, { timezone_name: "Asia/Tokyo" }) };
    case "los-angeles": return { ...state, schedule: fixtureSchedule(12, { schedule_date: "2026-10-09", timezone_name: "America/Los_Angeles" }) };
    case "expired": return { ...state, schedule: fixtureSchedule(16, { schedule_date: "2026-10-09" }) };
    case "stale": return { ...state, stale: true, error: "刷新失败" };
    case "failure": return { ...state, schedule: null, error: "今日日程暂时无法读取" };
    case "loading": return { ...state, schedule: null, loading: true };
    case "refresh": return { ...state, loading: true };
    case "updated": return { ...state, schedule: fixtureSchedule(6) };
    case "no-current": return { ...state, schedule: fixtureSchedule(-1, { current_index: null }) };
    case "pending": return { ...state, schedule: fixtureSchedule(-1, { status: "pending", blocks: [], current_index: null }) };
    case "retrying": return { ...state, schedule: fixtureSchedule(-1, { status: "retrying", blocks: [], current_index: null, next_retry_at: 123 }) };
    case "unavailable": return { ...state, schedule: fixtureSchedule(-1, { status: "unavailable", blocks: [], current_index: null }) };
    default: return state;
  }
}
