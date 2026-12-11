import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { readAppCssSource } from "../../helpers/appCssSourceForTests.mjs";
import { readSourceFamily } from "../../helpers/readSourceFamily.mjs";

const memorySource = readSourceFamily(new URL("../../../app/pages/Memory/Memory.tsx", import.meta.url), "utf8");
const graphSource = readSourceFamily(new URL("../../../app/features/memory/MemoryGraphCanvas.tsx", import.meta.url), "utf8");
const diarySource = readSourceFamily(new URL("../../../app/pages/Diary/Diary.tsx", import.meta.url), "utf8");
const scheduleSource = readSourceFamily(new URL("../../../app/pages/TodaySchedule/TodaySchedule.tsx", import.meta.url), "utf8");
const cssSource = readAppCssSource();
const graphCss = readFileSync(new URL("../../../app/features/memory/MemoryGraph.css", import.meta.url), "utf8");
const scheduleCss = readFileSync(new URL("../../../app/pages/TodaySchedule/ScheduleScene.css", import.meta.url), "utf8");
const diaryCss = readFileSync(new URL("../../../app/pages/Diary/diary-reading.css", import.meta.url), "utf8");

test("reading pages scroll while the interactive memory canvas fits the viewport", () => {
  assert.match(memorySource, /memory-page[^"\n]*h-full[^"\n]*min-h-0[^"\n]*overflow-hidden/);
  assert.match(diarySource, /diary-page[\s\S]*overflow-y-auto/);
  assert.match(scheduleSource, /today-schedule-page[^"\n]*h-full[^"\n]*min-h-0/);
  assert.match(scheduleCss, /@media \(max-width: 900px\)[\s\S]*\.t2-schedule\.today-schedule-page\s*\{[^}]*overflow-y:\s*auto/);
});

test("memory graph stage and svg fit the available height without a desktop minimum overflowing mobile", () => {
  assert.match(graphSource, /className="memory-graph-stage"/);
  assert.match(graphCss, /\.memory-graph-stage\s*\{[^}]*flex:\s*1;[^}]*min-height:\s*0;[^}]*overflow:\s*hidden/);
  assert.match(graphSource, /<svg\s+className="[^"\n]*h-full[^"\n]*w-full[^"\n]*min-h-0/);
  assert.match(cssSource, /\.memory-graph-stage\s*\{[^}]*min-height:\s*0/);
  assert.doesNotMatch(graphSource, /lg:min-h-\[620px\]/);
});

test("mobile graph overlays and reading panels use compact safe spacing", () => {
  assert.match(graphSource, /memory-graph-search/);
  assert.match(graphSource, /memory-graph-controls/);
  assert.match(graphSource, /aria-label="记忆总数"[\s\S]*className="sr-only"/);
  assert.match(diarySource, /diary-reader-panel/);
  assert.match(graphCss, /@media \(max-width: 640px\)[\s\S]*\.memory-graph-search/);
  assert.match(graphCss, /\.memory-graph-controls\s*\{[^}]*var\(--memory-nav-bottom/);
  assert.match(diaryCss, /\.diary-reader-panel\s*\{[^}]*min-width:\s*0;[^}]*padding:\s*20px 24px;/);
  assert.match(diaryCss, /@media \(min-width: 64rem\)[\s\S]*\.diary-reader-panel\s*\{[^}]*min-height:\s*0;[^}]*overflow:\s*hidden/);
  assert.match(cssSource, /\.t2-schedule\s*\{[^}]*padding-block: 8px 32px/);
});
