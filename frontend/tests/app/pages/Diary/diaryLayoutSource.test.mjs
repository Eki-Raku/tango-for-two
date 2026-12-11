import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const diarySource = readSourceFamily(new URL("../../../../app/pages/Diary/Diary.tsx", import.meta.url), "utf8");
const diaryStoreSource = readFileSync(new URL("../../../../app/stores/diaryStore.ts", import.meta.url), "utf8");
const calendarPath = new URL("../../../../app/components/ui/t2-diary-calendar.tsx", import.meta.url);
const calendarSource = existsSync(calendarPath) ? readFileSync(calendarPath, "utf8") : "";
const baseCalendarPath = new URL("../../../../app/components/ui/calendar.tsx", import.meta.url);
const baseCalendarSource = existsSync(baseCalendarPath) ? readFileSync(baseCalendarPath, "utf8") : "";

test("diary page uses the two-column calendar reader layout", () => {
  assert.match(diarySource, /T2DiaryCalendar/);
  const css = readFileSync(new URL("../../../../app/pages/Diary/diary-reading.css", import.meta.url), "utf8");
  assert.match(css, /min-width: 64rem/);
  assert.match(css, /grid-template-columns:/);
  assert.doesNotMatch(diarySource, /relationship_summary/);
  assert.doesNotMatch(diarySource, /<Dialog[\s>]/);
  assert.doesNotMatch(diarySource, /<Card[\s>]/);
});

test("diary empty state keeps the calendar reader shell", () => {
  assert.doesNotMatch(diarySource, /entries\.length === 0 \?/);
  assert.match(diarySource, /hasEntry \?/);
  assert.match(diarySource, /diaryEmptyState\(selectedDate, todayDate\)/);
  assert.match(diarySource, /role="status"/);
  assert.doesNotMatch(diarySource, /min-h-\[(24|31)rem\]|justify-center/);
});

test("diary uses shared navigation without a page hero", () => {
  assert.doesNotMatch(diarySource, /-mt-\[/);
  assert.match(diarySource, /flex h-full min-h-0/);
  assert.doesNotMatch(diarySource, /MemoryDiaryNavigation/);
  const layout = readFileSync(new URL("../../../../app/components/layout/MainLayout.tsx", import.meta.url), "utf8");
  assert.match(layout, /<MemoryDiaryNavigation \/>/);
  assert.doesNotMatch(diarySource, /PageHeader|diary-page-hero/);
  assert.doesNotMatch(diarySource, /前一天|后一天/);
  assert.match(diarySource, />今天</);
  assert.match(diarySource, />最近一篇</);
  assert.doesNotMatch(diarySource, /stats=\{\[/);
});

test("diary page uses one-screen shell with article-only scrolling on desktop", () => {
  assert.match(diarySource, /lg:overflow-hidden/);
  assert.match(diarySource, /lg:flex-1/);
  const css = readFileSync(new URL("../../../../app/pages/Diary/diary-reading.css", import.meta.url), "utf8");
  assert.match(css, /\.diary-reader-body.*overflow-y: auto/);
});

test("diary content does not fade through low-contrast states for reduced-motion users", () => {
  assert.match(diarySource, /useReducedMotion/);
  assert.match(diarySource, /initial=\{reducedMotion \? false : \{ opacity: 0 \}\}/);
  assert.match(diarySource, /transition=\{\{ duration: reducedMotion \? 0 : 0\.15 \}\}/);
});

test("diary rebuild is an explicit action for a completed local day", () => {
  assert.match(diarySource, /invalidated \?/);
  assert.match(diarySource, /重新整理这天/);
  assert.match(diarySource, /generateDiary\(config\.roleId, config\.companionName, selectedDate, \{ force: nativeGame, enhanced \}\)/);
  assert.match(diarySource, /onRebuild && selectedDate < todayDate/);
  assert.match(diarySource, /onClick=\{\(\) => onRebuild\(enhanced\)\}/);
  assert.match(diarySource, /记忆纠正后，这天的日记已失效/);
  assert.match(diarySource, /旧版本仍保留/);
  assert.doesNotMatch(diarySource, /setFullContent\(selectedEntry\.content\)/);
  assert.doesNotMatch(diarySource, /handleRefresh/);
  assert.doesNotMatch(diarySource, /NotebookPen|RefreshCw/);
  assert.doesNotMatch(diarySource, /生成今日日记|刷新日记|生成中|点击上方按钮/);
  assert.match(diarySource, /diaryEmptyState\(selectedDate, todayDate\)/);
  assert.doesNotMatch(diarySource, /今晚会记下一页/);
});

test("diary date help uses role timezone and generation hint only on an empty today", () => {
  assert.doesNotMatch(diarySource, /roleName=|当前角色：/);
  assert.match(diarySource, /diaryContext\.timezone_name/);
  assert.doesNotMatch(diarySource, /关系摘要/);
  assert.doesNotMatch(diarySource, /monogram|relationshipSummary/);
  assert.doesNotMatch(diarySource, /label: "全部"|label: "本月"|label: "未读"/);
  assert.match(diarySource, /<details[^>]*diary-date-help/);
  assert.match(diarySource, /selectedDate === todayDate \?/);
  assert.doesNotMatch(calendarSource, /所选日期/);
});

test("diary mobile calendar starts collapsed behind an accessible date toggle", () => {
  assert.match(diarySource, /useState\(false\)/);
  assert.match(diarySource, /aria-expanded=\{calendarExpanded\}/);
  assert.match(diarySource, /aria-controls="diary-calendar-panel"/);
  assert.match(diarySource, /id="diary-calendar-panel"/);
  assert.match(diarySource, /selectedDateInfo\.year/);
  assert.match(diarySource, /selectedDateInfo\.day/);
  assert.match(diarySource, /lg:hidden/);
  assert.match(diarySource, /hidden lg:block/);
  assert.match(diarySource, /setCalendarExpanded\(false\)/);
});

test("diary reader has no discovery state or unread-visibility treatment", () => {
  assert.doesNotMatch(diarySource, /diary_visibility/);
  assert.doesNotMatch(diarySource, /setDiscovered|discovered/);
  assert.doesNotMatch(diarySource, /她发现了|未读/);
});

test("diary selected day does not fall back to a different diary entry", () => {
  assert.doesNotMatch(diarySource, /entries\.find\(\(entry\) => entry\.dateKey === selectedDate\) \?\? entries\[0\]/);
  assert.match(diarySource, /selectedDate=\{selectedDate\}/);
  assert.doesNotMatch(diarySource, /selectedDate=\{selectedEntry\?\.dateKey \?\? selectedDate\}/);
  assert.doesNotMatch(diaryStoreSource, /set\(\{ selectedDate: latest\.dateKey \}\)/);
  assert.doesNotMatch(diaryStoreSource, /selectedDate: latest\.dateKey/);
});

test("game diary calendar wraps the Game calendar and marks diary dates", () => {
  assert.ok(calendarSource, "t2-diary-calendar.tsx should exist");
  assert.match(calendarSource, /import \{ Calendar \}/);
  assert.match(calendarSource, /zhCN/);
  assert.match(calendarSource, /entryDateKeys/);
  assert.match(calendarSource, /diary-day-has-entry/);
  assert.doesNotMatch(calendarSource, /disabled=\{\(date\)/);
  assert.doesNotMatch(calendarSource, /!entryDateSet\.has\(nextDateKey\)/);
  assert.doesNotMatch(calendarSource, /<DayPicker[\s>]/);
});

test("calendar today ring is visual-only and does not intercept date clicks", () => {
  assert.ok(baseCalendarSource, "calendar.tsx should exist");
  assert.match(baseCalendarSource, /before:pointer-events-none/);
  assert.match(baseCalendarSource, /data-\[selected=true\]:before:hidden/);
});

test("interactive outside-month dates keep readable contrast", () => {
  assert.match(baseCalendarSource, /outside:\s*cn\("text-muted-foreground opacity-100"/);
  assert.doesNotMatch(baseCalendarSource, /outside:\s*cn\("text-muted-foreground\/28 opacity-32"/);
});
