import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { T2DiaryCalendar } from "../../../../app/components/ui/t2-diary-calendar.tsx";

test("diary date accessible name adds entry presence and retains full date, today and selected", () => {
  const html = renderToStaticMarkup(React.createElement(T2DiaryCalendar, {
    entryDateKeys: ["2026-10-19"], selectedDate: "2026-10-19", todayDateKey: "2026-10-19",
    month: new Date("2026-10-01T12:00:00"), onMonthChange() {}, onSelectDate() {},
  }));
  assert.match(html, /aria-label="今天，2026年10月19日 星期一，已选择，有日记"/);
  assert.match(html, /aria-label="2026年10月18日 星期日"/);
  assert.doesNotMatch(html, /2026年10月18日 星期日[^"<>]*有日记/);
});
