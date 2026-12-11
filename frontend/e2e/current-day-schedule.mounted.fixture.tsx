import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { scheduleApi, type RoleCalendarMonthDay, type TodaySchedule } from "../app/lib/api/schedule";
import { syncBusinessClock } from "../app/lib/business-clock";
import { setStoredAuthTokens } from "../app/lib/auth-tokens";
import { ScopedTodaySchedulePage } from "../app/pages/TodaySchedule/TodaySchedule";
import { fixtureRollbackSchedule, fixtureSchedule } from "./current-day-schedule.data";
import "../app/app.css";

type Read = { roleId: number; signal?: AbortSignal; resolve: (value: TodaySchedule) => void; reject: (error: Error) => void };
const reads: Read[] = [];
const monthReads: string[] = [];
let generationCalls = 0;
const query = new URLSearchParams(location.search);
const scenario = query.get("case");
setStoredAuthTokens({ accessToken: "synthetic", sessionId: "schedule-boundaries" }, "http://isolated.invalid");
const januaryDays: RoleCalendarMonthDay[] = [{ date: "2027-01-01", entries: [{
  id: 1, entry_key: "new-month", calendar_ref: "new-month", entry_kind: "calendar_event",
  title: "新月预约", start_date: "2027-01-01", end_date: "2027-01-01", start_time: null,
  end_time: null, activity_type: "leisure", constraint_level: "soft", status: "confirmed",
}] }];
scheduleApi.fetchCalendar = async (roleId, month) => {
  monthReads.push(month);
  return {
    role_id: roleId, month, today: query.get("roleDate") || (scenario === "publication" ? "2027-01-01" : "2026-10-10"),
    timezone_name: query.get("roleZone") || "Asia/Shanghai", status: "ready", generation_version: 1, current_phase: null,
    days: scenario === "publication" && month === "2027-01" ? januaryDays : [],
  };
};
scheduleApi.ensureCalendar = async () => { generationCalls++; throw new Error("生成请求不允许出现在边界回归中"); };
scheduleApi.fetchToday = (roleId, _backend, signal) => new Promise((resolve, reject) => {
  reads.push({ roleId, signal, resolve, reject });
  if (scenario === "initial-month") {
    resolve(fixtureSchedule(0, { role_id: roleId, schedule_date: query.get("roleDate")!,
      timezone_name: query.get("roleZone")! }));
    return;
  }
  if (scenario === "publication" && reads.length === 1) {
    const prepared = { ...fixtureSchedule(0).blocks[0], activity: "元旦晨间安排" };
    resolve(fixtureSchedule(0, { schedule_date: "2027-01-01", blocks: [prepared], current: prepared }));
    return;
  }
  if (reads.length === 1) resolve(scenario?.startsWith("dst") ? fixtureRollbackSchedule(scenario === "dst-ended" ? 1 : 2) : scenario === "midnight"
    ? fixtureSchedule(16, { schedule_date: "2026-10-09", timezone_name: "America/Los_Angeles" })
    : fixtureSchedule(3));
});

const scheduleMounted = {
  get reads() { return reads.map(({ roleId, signal }) => ({ roleId, aborted: signal?.aborted })); },
  get monthReads() { return monthReads; },
  get generationCalls() { return generationCalls; },
  resolve(request: number, index: number, overrides: Partial<TodaySchedule> = {}) {
    reads[request].resolve(fixtureSchedule(index, { role_id: reads[request].roleId, ...overrides }));
  },
  rollback(request: number, index: number) {
    reads[request].resolve({ ...fixtureRollbackSchedule(index), role_id: reads[request].roleId });
  },
  fail(request: number) { reads[request].reject(new Error("合成边界读取失败")); },
  role(roleId: number) { window.dispatchEvent(new CustomEvent("schedule-fixture-role", { detail: roleId })); },
  simulate(isoTime: string) {
    syncBusinessClock(new Response(null, { headers: { "X-T2-Simulation-Time": String(Date.parse(isoTime) / 1000) } }));
  },
};
declare global {
  interface Window { scheduleMounted: typeof scheduleMounted }
}
window.scheduleMounted = scheduleMounted;

createRoot(document.getElementById("root")!).render(<BrowserRouter>
  <button type="button" aria-label="验证刷新前的焦点" style={{ fontSize: 12 }}>验证刷新前的焦点</button>
  <div style={{ height: "calc(100dvh - 24px)" }}>
    <ScopedTodaySchedulePage scheduleScopeKey="isolated-fixture-session" />
  </div>
</BrowserRouter>);
