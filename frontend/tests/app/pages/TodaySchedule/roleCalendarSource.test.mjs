import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { readApiSource } from "../../../helpers/apiSourceForTests.mjs";


const apiSource = readApiSource();
const pageSource = readFileSync(
  new URL("../../../../app/pages/TodaySchedule/TodaySchedule.tsx", import.meta.url),
  "utf8",
);
const worldlineUrl = new URL(
  "../../../../app/pages/TodaySchedule/RoleWorldline.tsx",
  import.meta.url,
);
const worldlineSource = existsSync(worldlineUrl) ? readFileSync(worldlineUrl, "utf8") : "";
const daySource = readFileSync(
  new URL("../../../../app/pages/TodaySchedule/RoleDaySchedule.tsx", import.meta.url),
  "utf8",
);



test("schedule API exposes separate month and today contracts", () => {
  for (const typeName of ["RoleCalendarEntry", "RoleCalendarMonth", "TodaySchedule"]) {
    assert.match(apiSource, new RegExp(`export type ${typeName}`));
  }
  assert.match(apiSource, /fetchCalendar\(roleId: number,\s*month: string/);
  assert.match(apiSource, /ensureCalendar\(roleId: number,\s*month: string/);
  assert.match(apiSource, /fetchToday\(roleId: number/);
  assert.match(apiSource, /\/schedule\/calendar/);
  assert.match(apiSource, /\/schedule\/calendar\/ensure/);
  assert.match(apiSource, /\/schedule\/today/);
});


test("schedule page keeps month plans and today schedule independent", () => {
  assert.doesNotMatch(pageSource, /<h1|schedule-toolbar|PageHero/);
  assert.doesNotMatch(pageSource, /返回联络/);
  assert.match(pageSource, /RoleWorldline/);
  assert.match(pageSource, /RoleDaySchedule/);
  assert.match(pageSource, /scheduleApi\.fetchCalendar/);
  assert.match(pageSource, /scheduleApi\.ensureCalendar/);
  assert.match(pageSource, /scheduleApi\.fetchToday\(\s*config\.roleId/);
  assert.doesNotMatch(pageSource, /scheduleApi\.fetchDay|selectedDate|setSelectedDate|onSelect/);
  assert.doesNotMatch(pageSource, /PageHero/);
  assert.doesNotMatch(pageSource, />生成月历</);
  assert.doesNotMatch(pageSource, />刷新月历</);
});


test("worldline keeps years visible when a date range crosses a year boundary", () => {
  assert.match(worldlineSource, /const crossesYear =/);
  assert.match(worldlineSource, /entry\.start_date\.slice\(0, 4\)/);
  assert.match(worldlineSource, /entry\.end_date\.slice\(0, 4\)/);
});

test("schedule refreshes from role events and polls only while generation is pending", () => {
  assert.match(pageSource, /t2-world-state-changed/);
  assert.match(pageSource, /addEventListener\(\s*WORLD_STATE_CHANGED_EVENT/);
  assert.match(pageSource, /detail\.roleId\s*!==\s*config\.roleId/);
  assert.equal((pageSource.match(/window\.setInterval\(/g) || []).length, 2);
  assert.match(pageSource, /if \(calendar\?\.status !== "pending"\) return;\s*const timer = window\.setInterval/);
  assert.match(pageSource, /if \(!todayPending && !\(currentMonthPublished && todayAwaitingCalendar\)\) return;\s*const timer = window\.setInterval/);
});


test("daily worldline presents every block from the independent today payload", () => {
  assert.match(daySource, /schedule\?\.blocks/);
  assert.match(daySource, /blocks\.map/);
  assert.match(daySource, /今日日程/);
  assert.match(daySource, /data-interruptibility/);
  assert.doesNotMatch(daySource, /RoleCalendarDay|day\.entries|role-day-calendar-plan/);
});
