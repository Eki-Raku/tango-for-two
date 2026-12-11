import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readApiSource } from "../../../helpers/apiSourceForTests.mjs";



const apiSource = readApiSource();
const scheduleSource = readFileSync(new URL("../../../../app/pages/TodaySchedule/TodaySchedule.tsx", import.meta.url), "utf8");
const daySource = readFileSync(new URL("../../../../app/pages/TodaySchedule/RoleDaySchedule.tsx", import.meta.url), "utf8");


test("today schedule API keeps the five-state generation contract", () => {
  const typeBody = /export type TodaySchedule = \{([\s\S]*?)\n\};/.exec(apiSource)?.[1] || "";
  for (const status of ["pending", "ready", "retrying", "unavailable", "superseded"]) {
    assert.match(typeBody, new RegExp(`"${status}"`));
  }
  assert.match(typeBody, /generation_version:\s*number/);
  assert.match(typeBody, /attempt_count:\s*number/);
  assert.match(typeBody, /next_retry_at:\s*number\s*\|\s*null/);
  assert.match(typeBody, /failure_class:\s*string\s*\|\s*null/);
  assert.match(typeBody, /prompt_version:\s*string/);
});


test("unknown interruptibility is represented instead of being rendered as free", () => {
  const typeBody = /export type ScheduleBlock = \{([\s\S]*?)\n\};/.exec(apiSource)?.[1] || "";
  assert.match(
    typeBody,
    /interruptibility:\s*"free"\s*\|\s*"delayed"\s*\|\s*"blocked"\s*\|\s*"unknown"/,
  );
  assert.match(daySource, /unknown\s*:\s*"[^"]+"/);
});


test("today schedule distinguishes pending retrying and unavailable states", () => {
  for (const status of ["pending", "retrying", "unavailable"]) {
    assert.match(daySource, new RegExp(`${status}\\s*:`));
  }
  assert.match(daySource, /SCHEDULE_STATUS_LABELS\[scheduleStatus\]/);
  assert.match(daySource, /\{generationStatus\}/);
  assert.match(daySource, /aria-live="polite"/);
  assert.doesNotMatch(daySource, /今天的日程尚未准备好/);
});


test("today schedule requests the role schedule without a browser timezone override", () => {
  const apiBody = /export const scheduleApi = \{([\s\S]*?)\n\};/.exec(apiSource)?.[1] || "";

  assert.match(apiBody, /role_id=/);
  assert.doesNotMatch(apiBody, /getClientTimezoneName/);
  assert.doesNotMatch(apiBody, /timezone_name=/);
});

test("today schedule aborts superseded month and today requests before applying state", () => {
  assert.match(scheduleSource, /RequestDeduplicator/);
  assert.match(scheduleSource, /controller\.signal/);
  assert.match(scheduleSource, /if \(controller\.signal\.aborted\) return/);
  assert.match(scheduleSource, /cancelAll\(\)/);
});
