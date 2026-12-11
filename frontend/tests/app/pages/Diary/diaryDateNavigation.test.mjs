import assert from "node:assert/strict";
import test from "node:test";
import { calendarDate, calendarDateKey } from "../../../../app/lib/civil-date.ts";
import { formatDiaryDate, isDiaryDateKey, diaryEmptyState, diaryMonthFromFields, shiftDiaryMonth } from "../../../../app/pages/Diary/diaryDateNavigation.ts";

test("month/year browsing and precise input preserve civil years including 0001-0099", () => {
  const january = diaryMonthFromFields("2026", "1");
  assert.equal(shiftDiaryMonth(january, -1).getFullYear(), 2025);
  assert.equal(shiftDiaryMonth(january, -1).getMonth(), 11);
  assert.equal(shiftDiaryMonth(january, 12).getFullYear(), 2027);
  assert.equal(diaryMonthFromFields("1970", "5").getMonth(), 4);
  assert.equal(diaryMonthFromFields("0001", "1").getFullYear(), 1);
  assert.equal(shiftDiaryMonth(diaryMonthFromFields("1", "1"), -1), null);
  assert.equal(shiftDiaryMonth(diaryMonthFromFields("9999", "12"), 1), null);
});

test("invalid precise input cannot silently normalize to another year or month", () => {
  for (const year of ["0", "10000", "-1", "20.5", "1e3", "", "abc"]) assert.equal(diaryMonthFromFields(year, "1"), null);
  for (const month of ["0", "13", "1.5", ""]) assert.equal(diaryMonthFromFields("2026", month), null);
});

test("empty-date wording uses the role civil date and does not promise generation", () => {
  assert.match(diaryEmptyState("2026-10-18", "2026-10-17"), /尚未到来/);
  assert.match(diaryEmptyState("2026-10-17", "2026-10-17"), /今天暂无/);
  assert.equal(diaryEmptyState("1970-05-05", "2026-10-17"), "这天暂无可查看的日记。");
});

test("role date survives a device's skipped day, repeated day and daylight saving transition", () => {
  const original = process.env.TZ;
  try {
    for (const zone of ["UTC", "Asia/Taipei", "America/New_York", "Pacific/Apia", "Pacific/Kiritimati", "Pacific/Kwajalein"]) {
      process.env.TZ = zone;
      for (const day of ["1892-07-04", "1993-08-21", "1994-12-31", "2011-12-30", "2024-02-29", "2026-03-08", "2026-11-01", "0001-01-01", "9999-12-31"]) {
        const date = calendarDate(day);
        const expected = new Date(day + "T00:00:00Z");
        assert.equal(calendarDateKey(date), day);
        assert.deepEqual([date.getFullYear(), date.getMonth()+1, date.getDate()], day.split("-").map(Number));
        assert.equal(formatDiaryDate(day).weekday, "星期" + "日一二三四五六"[expected.getUTCDay()]);
        assert.equal(formatDiaryDate(day).day, (expected.getUTCMonth()+1) + "月" + expected.getUTCDate() + "日");
      }
    }
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});

test("the day picker accepts exactly the valid dates throughout a Gregorian cycle", () => {
  for (let year = 2000; year < 2400; year++) {
    for (let month = 1; month <= 12; month++) {
      const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
      const length = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month-1];
      for (let day = 1; day <= 32; day++) {
        const key = [year, String(month).padStart(2,"0"), String(day).padStart(2,"0")].join("-");
        assert.equal(isDiaryDateKey(key), day <= length);
      }
    }
  }
});
