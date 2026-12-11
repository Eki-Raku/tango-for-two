import assert from "node:assert/strict";
import test from "node:test";
import { calendarStatusLabel, calendarEmptyLabel } from "../../../../app/pages/TodaySchedule/calendarPresentation.ts";

const calendar = status => ({ month: "2026-09", status, current_phase: null });

test("a missing historical month does not claim planning, and selected date is explicit", () => {
  assert.equal(calendarStatusLabel(calendar("missing"), "2026-09", false), "2026年9月暂无计划");
  assert.equal(calendarEmptyLabel(calendar("missing"), "2026-09", false), "2026年9月暂无计划");
});

test("planning, retrying and unavailable are separate backend states", () => {
  for (const [status, text] of [["pending", "正在规划"], ["retrying", "正在重新规划"], ["unavailable", "计划暂不可用"], ["superseded", "计划已更新"]]) {
    assert.equal(calendarStatusLabel(calendar(status), "2026-09", false), `2026年9月${text}`);
    assert.equal(calendarEmptyLabel(calendar(status), "2026-09", false), `2026年9月${text}`);
  }
});

test("new month reads and failures do not reuse an old phase or pretend planning", () => {
  const previous = { ...calendar("ready"), current_phase: { title: "旧月份阶段" } };
  assert.equal(calendarStatusLabel(previous, "2026-10", false), "2026年10月正在读取计划");
  assert.equal(calendarStatusLabel(null, "2026-10", false, "合成读取错误"), "2026年10月计划读取失败");
  assert.equal(calendarEmptyLabel(null, "2026-10", true, "旧错误"), "2026年10月正在读取计划");
});

test("ready phase and a ready month without extra entries keep their meanings", () => {
  assert.equal(calendarStatusLabel({ ...calendar("ready"), current_phase: { title: "秋季练习" } }, "2026-09", false), "2026年9月秋季练习");
  assert.equal(calendarStatusLabel(calendar("ready"), "2026-09", false), "2026年9月日常节奏");
  assert.equal(calendarEmptyLabel(calendar("ready"), "2026-09", false), "2026年9月没有额外计划");
});
