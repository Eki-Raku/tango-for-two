import assert from "node:assert/strict";
import test from "node:test";
import { dayScheduleBounds, dayScheduleBoundsExpired, nextRoleMidnight, nextRoleOffsetChange } from "../../../../app/pages/TodaySchedule/dayScheduleBoundary.ts";
import { fixtureSchedule } from "../../../../e2e/current-day-schedule.data.ts";

test("server current end and role midnight become distinct UTC deadlines", () => {
  assert.deepEqual(dayScheduleBounds(fixtureSchedule()), {
    start: Date.parse("2026-10-10T01:00:00Z"), expires: Date.parse("2026-10-10T02:00:00Z"),
    timezone: "Asia/Shanghai", offset: 8 * 60 * 60_000,
  });
  assert.equal(nextRoleMidnight("Asia/Shanghai", Date.parse("2026-10-10T01:59:00Z")), Date.parse("2026-10-10T16:00:00Z"));
});

test("a rollback expires the snapshot before its unambiguous 02:00 end", () => {
  const current = { ...fixtureSchedule().current, start: "01:30", end: "02:00" };
  const schedule = fixtureSchedule(3, { schedule_date: "2026-11-01", timezone_name: "America/New_York", current });
  const read = Date.parse("2026-11-01T05:40:00Z"), rollback = Date.parse("2026-11-01T06:00:00Z");
  const bounds = dayScheduleBounds(schedule, read);
  assert.equal(bounds.expires, rollback);
  assert.equal(nextRoleOffsetChange(schedule.timezone_name, read), rollback);
  assert.equal(dayScheduleBoundsExpired(bounds, rollback - 1), false);
  assert.equal(dayScheduleBoundsExpired(bounds, Date.parse("2026-11-01T06:10:00Z")), true);
  assert.equal(nextRoleOffsetChange(schedule.timezone_name, rollback), null);
  // 回拨后成功信封里的旧时段也不能被当成已确认目标。
  const stale = dayScheduleBounds(schedule, Date.parse("2026-11-01T06:10:00Z"));
  assert.equal(stale.start, Date.parse("2026-11-01T06:30:00Z"));
  assert.equal(dayScheduleBoundsExpired(stale, Date.parse("2026-11-01T06:10:00Z")), true);
  const ended = { ...schedule, current: { ...current, start: "01:00", end: "01:20" } };
  const firstFold = dayScheduleBounds(ended, Date.parse("2026-11-01T05:25:00Z"));
  assert.equal(firstFold.expires, Date.parse("2026-11-01T05:20:00Z"));
  assert.equal(dayScheduleBoundsExpired(firstFold, Date.parse("2026-11-01T05:25:00Z")), true);
});

test("simulation rewinding across an offset change invalidates an otherwise spanning block", () => {
  const current = { ...fixtureSchedule().current, start: "00:00", end: "07:00" };
  const schedule = fixtureSchedule(0, { schedule_date: "2026-11-01", timezone_name: "America/New_York", current });
  const after = dayScheduleBounds(schedule, Date.parse("2026-11-01T06:10:00Z"));
  assert.equal(dayScheduleBoundsExpired(after, Date.parse("2026-11-01T05:50:00Z")), true);
  assert.equal(dayScheduleBoundsExpired(after, Date.parse("2026-11-01T06:10:00.123Z")), false);
});

test("24:00 and Los Angeles midnight coincide, independent of the browser timezone", () => {
  const schedule = fixtureSchedule(16, { schedule_date: "2026-10-09", timezone_name: "America/Los_Angeles" });
  const now = Date.parse("2026-10-10T06:59:00Z");
  assert.equal(dayScheduleBounds(schedule).expires, Date.parse("2026-10-10T07:00:00Z"));
  assert.equal(nextRoleMidnight(schedule.timezone_name, now), dayScheduleBounds(schedule).expires);
});

test("midnight conversion follows DST day length", () => {
  assert.equal(nextRoleMidnight("America/New_York", Date.parse("2026-03-08T05:00:00Z")), Date.parse("2026-03-09T04:00:00Z"));
  assert.equal(nextRoleMidnight("America/New_York", Date.parse("2026-11-01T04:00:00Z")), Date.parse("2026-11-02T05:00:00Z"));
});

test("a skipped local boundary expires at the clock jump; a repeated hour uses the observed fold", () => {
  const current = { ...fixtureSchedule().current, start: "01:00", end: "02:30" };
  const spring = fixtureSchedule(3, { schedule_date: "2026-03-08", timezone_name: "America/New_York", current });
  assert.equal(dayScheduleBounds(spring, Date.parse("2026-03-08T06:30:00Z")).expires, Date.parse("2026-03-08T07:00:00Z"));
  const autumn = fixtureSchedule(3, { schedule_date: "2026-11-01", timezone_name: "America/New_York", current: { ...current, end: "01:45" } });
  assert.equal(dayScheduleBounds(autumn, Date.parse("2026-11-01T05:30:00Z")).expires, Date.parse("2026-11-01T05:45:00Z"));
  assert.equal(dayScheduleBounds(autumn, Date.parse("2026-11-01T06:30:00Z")).expires, Date.parse("2026-11-01T06:45:00Z"));
});

test("an invalid or missing clock does not invent a current block", () => {
  assert.equal(dayScheduleBounds(null), null);
  assert.equal(dayScheduleBounds(fixtureSchedule(3, { timezone_name: "bad-zone" })), null);
  assert.equal(nextRoleMidnight("bad-zone", Date.now()), null);
  const missing = fixtureSchedule(-1, { current_index: null });
  assert.equal(dayScheduleBounds(missing).expires, Date.parse("2026-10-10T16:00:00Z"));
});
