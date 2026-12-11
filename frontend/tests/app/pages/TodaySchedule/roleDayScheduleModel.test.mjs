import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  resolveAutonomousLifeState,
  scheduleDateLabel,
  scheduleDayExpired,
  selectDayScheduleFocus,
} from "../../../../app/pages/TodaySchedule/roleDayScheduleModel.ts";
import { fixtureBlocks, fixtureSchedule, fixtureState } from "../../../../e2e/current-day-schedule.data.ts";

test("uses the server current block and skips every following unknown block", () => {
  const current = { ...fixtureBlocks[3], activity: "服务端当前安排" };
  const focus = selectDayScheduleFocus(fixtureSchedule(3, { current }));
  assert.equal(focus.current, current);
  assert.equal(focus.currentIndex, 3);
  assert.equal(focus.next, fixtureBlocks[6]);
  const unknown = selectDayScheduleFocus(fixtureSchedule(4));
  assert.equal(unknown.current.activity_type, "unknown");
  assert.equal(unknown.next, fixtureBlocks[6]);
});

test("last block has no next known plan and midnight starts at the server first block", () => {
  assert.equal(selectDayScheduleFocus(fixtureState("last").schedule).next, null);
  const midnight = selectDayScheduleFocus(fixtureState("midnight").schedule);
  assert.equal(midnight.current, fixtureBlocks[0]);
  assert.equal(midnight.next, fixtureBlocks[1]);
  const unknownTail = fixtureSchedule(3, { blocks: fixtureBlocks.slice(0, 6) });
  assert.equal(selectDayScheduleFocus(unknownTail).next, null);
});

test("missing or invalid server index does not guess now or the next block", () => {
  for (const current_index of [null, -1, 99, 1.5]) {
    assert.deepEqual(selectDayScheduleFocus(fixtureSchedule(3, { current_index })), { currentIndex: null, current: null, next: null });
  }
  assert.equal(selectDayScheduleFocus(fixtureSchedule(3, { status: "pending" })).current, null);
  assert.equal(selectDayScheduleFocus(null).next, null);
});

test("expiry uses the role date across timezones and midnight without recalculating current", () => {
  const now = new Date("2026-10-10T01:30:00Z");
  for (const name of ["known", "tokyo", "los-angeles"]) {
    const schedule = fixtureState(name).schedule;
    assert.equal(scheduleDayExpired(schedule, now), false, name);
    assert.equal(selectDayScheduleFocus(schedule).currentIndex, schedule.current_index);
  }
  assert.equal(scheduleDayExpired(fixtureState("expired").schedule, now), true);
  assert.equal(scheduleDayExpired(fixtureSchedule(), new Date("2026-10-09T15:59:59Z")), true);
  assert.equal(scheduleDayExpired(fixtureSchedule(), new Date("2026-10-09T16:00:00Z")), false);
  assert.equal(scheduleDayExpired(fixtureSchedule(), new Date("2026-10-10T16:00:00Z")), true);
  assert.equal(scheduleDayExpired(fixtureSchedule(3, { timezone_name: "invalid-zone" }), now), true);
  assert.equal(scheduleDateLabel("2026-10-09"), "2026年10月9日");
});

test("the normal schedule page presents today's component before the month worldline", () => {
  const source = readFileSync(new URL("../../../../app/pages/TodaySchedule/TodaySchedule.tsx", import.meta.url), "utf8");
  assert.ok(source.indexOf("<RoleDaySchedule") < source.indexOf("<RoleWorldline"));
});

test("explicit boolean background state takes precedence over the schedule source", () => {
  assert.deepEqual(resolveAutonomousLifeState({ shared: true, background_enabled: false }, { source: "shared" }), {
    shared: true, enabled: false, archived: false,
  });
  assert.deepEqual(resolveAutonomousLifeState({ background_enabled: true }, { source: "shared_paused" }), {
    shared: true, enabled: true, archived: false,
  });
  assert.deepEqual(resolveAutonomousLifeState({ background_enabled: false }, null), {
    shared: true, enabled: false, archived: false,
  });
});

test("shared schedule sources determine background state without an explicit boolean", () => {
  for (const [source, enabled] of [["shared", true], ["shared_paused", false]]) {
    const expected = { shared: true, enabled, archived: false };
    assert.deepEqual(resolveAutonomousLifeState(undefined, { source }), expected);
    for (const background_enabled of [undefined, null, "false", 0]) {
      assert.deepEqual(resolveAutonomousLifeState({ background_enabled }, { source }), expected);
    }
  }
});

test("a shared role without a background flag or schedule source has unknown background state", () => {
  assert.deepEqual(resolveAutonomousLifeState({ shared: true }, null), {
    shared: true, enabled: null, archived: false,
  });
});

test("an archived role retains its recorded background state and is marked archived", () => {
  const role = { shared: true, background_enabled: true, archived_at: "2026-11-24T01:00:00Z" };
  assert.deepEqual(resolveAutonomousLifeState(role, null), { shared: true, enabled: true, archived: true });
  assert.deepEqual(resolveAutonomousLifeState({ ...role, archived_at: null }, null), {
    shared: true, enabled: true, archived: false,
  });
});

test("local and unidentified roles stay unclassified without a shared schedule or boolean flag", () => {
  const local = { shared: false, enabled: null, archived: false };
  assert.deepEqual(resolveAutonomousLifeState(undefined, null), local);
  assert.deepEqual(resolveAutonomousLifeState({ shared: false }, { source: "synthetic" }), local);
  assert.deepEqual(resolveAutonomousLifeState({ shared: false, background_enabled: "true" }, { source: "synthetic" }), local);
});
