import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readApiSource } from "../../../helpers/apiSourceForTests.mjs";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";



const routesSource = readSourceFamily(new URL("../../../../app/routes.ts", import.meta.url), "utf8");
const apiSource = readApiSource();
const layoutSource = readSourceFamily(new URL("../../../../app/components/layout/MainLayout.tsx", import.meta.url), "utf8");
const chatSource = readSourceFamily(new URL("../../../../app/pages/Chat/Chat.tsx", import.meta.url), "utf8");
const lifeSource = readFileSync(new URL("../../../../app/pages/Chat/useChatLifeSnapshot.ts", import.meta.url), "utf8");
const scheduleSource = readSourceFamily(new URL("../../../../app/pages/TodaySchedule/TodaySchedule.tsx", import.meta.url), "utf8");
const daySource = readSourceFamily(new URL("../../../../app/pages/TodaySchedule/RoleDaySchedule.tsx", import.meta.url), "utf8");


test("chat notch is the concise entry to today's schedule", () => {
  assert.match(chatSource, /to="\/schedule"/);
  assert.match(chatSource, /查看近况与日程/);
  assert.match(layoutSource, /<ChatActivitySheet/);
  assert.match(layoutSource, /compactRoleStatusLabel/);
  assert.doesNotMatch(layoutSource, /rolePresence\.label/);
  assert.doesNotMatch(layoutSource, /isSending/);
});


test("today schedule has a real route and typed API client", () => {
  assert.match(routesSource, /route\("schedule",\s*"pages\/TodaySchedule\/TodaySchedule\.tsx"\)/);
  assert.match(apiSource, /export type TodaySchedule/);
  assert.match(apiSource, /fetchToday\(roleId: number/);
  assert.match(apiSource, /\/schedule\/today\?/);
});


test("schedule page renders the monthly arrangements and preserves today's timeline marker", () => {
  assert.doesNotMatch(scheduleSource, /<h1|schedule-toolbar|PageHero/);
  assert.match(scheduleSource, /RoleWorldline/);
  assert.match(scheduleSource, /scheduleApi\.fetchCalendar/);
  assert.match(scheduleSource, /scheduleApi\.fetchToday\(\s*config\.roleId/);
  assert.doesNotMatch(scheduleSource, /RolePlanTimeline|RoleMonthCalendar|fetchDay|selectedDate/);
  assert.match(daySource, /current_index/);
  assert.match(daySource, /data-schedule-current/);
  assert.doesNotMatch(scheduleSource, /生成日程|重新生成/);
});

test("schedule page derives the current month from the role clock before rendering cached plans", () => {
  assert.match(scheduleSource, /zonedCalendarDate\(businessDate\(\), timezone\)/);
  assert.match(scheduleSource, /scopedToday\.schedule_date <= roleToday/);
  assert.match(scheduleSource, /selectedCalendar && month > currentMonth/);
});

test("presence and schedule refresh after life-state transitions", () => {
  assert.match(chatSource, /useChatRoleContext\(\{/);
  assert.match(layoutSource, /const life = useChatLifeSnapshot\(/);
  assert.match(chatSource, /useOutletContext<ReturnType<typeof useChatLifeSnapshot>>/);
  assert.equal((lifeSource.match(/setInterval\(/g) || []).length, 1);
  assert.match(lifeSource, /setInterval\(\(\) => \{ if \(document\.visibilityState !== "hidden"\) void refreshBoth\(\); \}, 60_000\)/);
  assert.match(lifeSource, /subscribeVisibleResume\(\(\) => \{ void refreshBoth\(\); \}\)/);
  assert.match(lifeSource, /detail\?\.roleId === options\.roleId\) void refreshBoth\(\)/);
  assert.match(lifeSource, /addEventListener\("t2-world-state-changed", changed\)/);
  assert.match(lifeSource, /clearInterval\(poll\)/);
  assert.match(lifeSource, /unsubscribeResume\(\)/);
  assert.match(lifeSource, /removeEventListener\("t2-world-state-changed", changed\)/);
  assert.doesNotMatch(chatSource + layoutSource, /setInterval\(refreshPresence, 60_000\)|addEventListener\("focus", refreshPresence\)/);
  assert.match(scheduleSource, /addEventListener\("focus", refreshOnFocus\)/);
  assert.match(scheduleSource, /WORLD_STATE_CHANGED_EVENT/);
  assert.match(scheduleSource, /addEventListener\(\s*WORLD_STATE_CHANGED_EVENT/);
  assert.match(scheduleSource, /document\.visibilityState === "visible" && !calendarRequestsRef\.current\.has\("calendar"\)/);
  assert.match(scheduleSource, /document\.visibilityState === "visible" && !todayRequestsRef\.current\.has\("today"\)/);
  assert.match(daySource, /可联系/);
  assert.match(daySource, /可能稍后回复/);
  assert.match(daySource, /暂不适合打扰/);
});
