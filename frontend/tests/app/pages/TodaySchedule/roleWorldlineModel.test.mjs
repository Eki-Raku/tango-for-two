import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";


const modelUrl = new URL(
  "../../../../app/pages/TodaySchedule/roleWorldlineModel.ts",
  import.meta.url,
);
const model = existsSync(modelUrl)
  ? await import(modelUrl.href)
  : {};

function entry(overrides) {
  return {
    id: null,
    entry_key: overrides.calendar_ref,
    entry_kind: "recurring_routine",
    title: overrides.calendar_ref,
    start_date: "2026-07-01",
    end_date: "2026-07-31",
    start_time: null,
    end_time: null,
    activity_type: "personal",
    constraint_level: "soft",
    status: "tentative",
    note: "",
    ...overrides,
  };
}

test("same-date plans keep independent narrative positions instead of overlapping", () => {
  assert.equal(typeof model.collectRoleWorldlineEntries, "function");
  const phase = entry({
    calendar_ref: "phase",
    entry_kind: "life_phase",
    title: "暑假",
  });
  const practice = entry({
    calendar_ref: "practice",
    title: "每日魔术修行",
    start_time: "09:00",
  });
  const contact = entry({
    calendar_ref: "contact",
    title: "晚间跨次元通讯",
    start_time: "21:00",
  });
  const calendar = {
    role_id: 1,
    month: "2026-07",
    timezone_name: "Asia/Shanghai",
    status: "ready",
    generation_version: 1,
    current_phase: phase,
    days: [
      { date: "2026-07-01", entries: [phase, practice, contact] },
      { date: "2026-07-02", entries: [phase, practice, contact] },
    ],
  };

  const result = model.collectRoleWorldlineEntries(calendar);

  assert.deepEqual(
    result.map((item) => item.calendar_ref),
    ["phase", "practice", "contact"],
  );
  assert.equal(new Set(result.map((item) => item.calendar_ref)).size, 3);
});

test("worldline ordering uses start date and time instead of duration width", () => {
  assert.equal(typeof model.collectRoleWorldlineEntries, "function");
  const later = entry({
    calendar_ref: "later",
    entry_kind: "calendar_event",
    start_date: "2026-07-20",
    end_date: "2026-07-20",
  });
  const earlier = entry({
    calendar_ref: "earlier",
    entry_kind: "calendar_event",
    start_date: "2026-07-15",
    end_date: "2026-07-15",
  });

  const result = model.collectRoleWorldlineEntries({
    role_id: 1,
    month: "2026-07",
    timezone_name: "Asia/Shanghai",
    status: "ready",
    generation_version: 1,
    current_phase: null,
    days: [{ date: "2026-07-15", entries: [later, earlier] }],
  });

  assert.deepEqual(
    result.map((item) => item.calendar_ref),
    ["earlier", "later"],
  );
});

test("overlapping semantic phases from adjacent planner windows collapse", () => {
  assert.equal(typeof model.collectRoleWorldlineEntries, "function");
  const julyPhase = entry({
    calendar_ref: "phase-july",
    entry_kind: "life_phase",
    title: "暑假",
    start_date: "2026-07-01",
    end_date: "2026-08-31",
    activity_type: "leisure",
    constraint_level: "hard",
  });
  const augustPhase = entry({
    calendar_ref: "phase-august",
    entry_kind: "life_phase",
    title: "暑假",
    start_date: "2026-07-20",
    end_date: "2026-08-31",
    activity_type: "leisure",
    constraint_level: "hard",
  });

  const result = model.collectRoleWorldlineEntries({
    role_id: 1,
    month: "2026-07",
    timezone_name: "Asia/Shanghai",
    status: "ready",
    generation_version: 1,
    current_phase: julyPhase,
    days: [
      { date: "2026-07-20", entries: [julyPhase, augustPhase] },
    ],
  });

  assert.deepEqual(
    result.map((item) => item.calendar_ref),
    ["phase-july"],
  );
});

test("same named phase stays one segment when planner classification drifts", () => {
  assert.equal(typeof model.collectRoleWorldlineEntries, "function");
  const original = entry({
    calendar_ref: "phase-original",
    entry_kind: "life_phase",
    title: "长期驻留",
    start_date: "2026-07-01",
    end_date: "2026-08-31",
    activity_type: "travel",
    constraint_level: "hard",
  });
  const repeated = entry({
    calendar_ref: "phase-followup",
    entry_kind: "life_phase",
    title: "长期驻留",
    start_date: "2026-07-20",
    end_date: "2026-08-31",
    activity_type: "personal",
    constraint_level: "soft",
  });

  const result = model.collectRoleWorldlineEntries({
    role_id: 1,
    month: "2026-07",
    timezone_name: "Asia/Shanghai",
    status: "ready",
    generation_version: 1,
    current_phase: original,
    days: [
      { date: "2026-07-20", entries: [original, repeated] },
    ],
  });

  assert.deepEqual(
    result.map((item) => item.calendar_ref),
    ["phase-original"],
  );
});

test("same named phases remain separate when their date ranges do not overlap", () => {
  const earlier = entry({
    calendar_ref: "phase-earlier",
    entry_kind: "life_phase",
    title: "驻留期",
    start_date: "2026-07-01",
    end_date: "2026-07-10",
  });
  const later = entry({
    calendar_ref: "phase-later",
    entry_kind: "life_phase",
    title: "驻留期",
    start_date: "2026-07-20",
    end_date: "2026-07-31",
  });

  const result = model.collectRoleWorldlineEntries({
    role_id: 1,
    month: "2026-07",
    timezone_name: "Asia/Shanghai",
    status: "ready",
    generation_version: 1,
    current_phase: null,
    days: [
      { date: "2026-07-01", entries: [earlier] },
      { date: "2026-07-20", entries: [later] },
    ],
  });

  assert.deepEqual(
    result.map((item) => item.calendar_ref),
    ["phase-earlier", "phase-later"],
  );
});
