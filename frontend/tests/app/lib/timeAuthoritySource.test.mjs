import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readApiSource } from "../../helpers/apiSourceForTests.mjs";
import { readSourceFamily } from "../../helpers/readSourceFamily.mjs";

const apiSource = readApiSource();
const profileSource = readSourceFamily(new URL("../../../app/pages/Profile/Profile.tsx", import.meta.url), "utf8");
const roleEditSource = readSourceFamily(new URL("../../../app/pages/RoleEdit/RoleEdit.tsx", import.meta.url), "utf8");
const roleSavePayloadSource = readSourceFamily(new URL("../../../app/stores/role/roleSavePayload.ts", import.meta.url), "utf8");
const chatSource = readSourceFamily(new URL("../../../app/pages/Chat/Chat.tsx", import.meta.url), "utf8");
const groupingUrl = new URL("../../../app/components/chat/messageTimeGrouping.ts", import.meta.url);
const groupingSource = readSourceFamily(groupingUrl, "utf8");

test("auth and role API contracts expose explicit time authorities", () => {
  const authProfile = apiSource.match(/export type AuthUserProfile[\s\S]*?};/)?.[0] ?? "";
  const roleDetail = apiSource.match(/export type RoleDetail[\s\S]*?};/)?.[0] ?? "";

  assert.match(authProfile, /user_timezone:\s*string\s*\|\s*null/);
  assert.match(authProfile, /display_timezone:\s*string\s*\|\s*null/);
  assert.match(roleDetail, /role_timezone:\s*string\s*\|\s*null/);
  assert.match(apiSource, /updateTimezones\([\s\S]*?\/auth\/profile[\s\S]*?method:\s*"PATCH"/);
});

test("business requests and the profile selection follow account time authorities without implicit browser writes", () => {
  const chatBody = apiSource.match(/export const chatApi[\s\S]*?export type MemoryItem/)?.[0] ?? "";
  const memoryBody = apiSource.match(/export const memoryApi[\s\S]*?forgetMemory/)?.[0] ?? "";
  const scheduleBody = apiSource.match(/export const scheduleApi[\s\S]*?};/)?.[0] ?? "";

  assert.doesNotMatch(chatBody, /timezone_name:\s*getClientTimezoneName\(\)/);
  assert.doesNotMatch(memoryBody, /timezone_name:\s*getClientTimezoneName\(\)/);
  assert.doesNotMatch(scheduleBody, /timezone_name=.*getClientTimezoneName\(\)/);
  assert.doesNotMatch(apiSource, /getClientTimezoneName/);
  assert.doesNotMatch(profileSource, /getClientTimezoneName/);
  assert.match(profileSource, /profileDisplayTimezone\(currentUser\)/);
  assert.match(profileSource, /setTimezone\(displayTimezone\)/);
});

test("Profile edits one searchable timezone choice and persists both time authorities", () => {
  assert.match(profileSource, /user_timezone/);
  assert.match(profileSource, /display_timezone/);
  assert.match(profileSource, /authApi\.updateTimezones/);
  assert.match(profileSource, /ProfileTimezoneField/);
  assert.match(profileSource, /formatSessionTime\([^,]+,\s*displayTimezone\)/);
});

test("RoleEdit explicitly edits and persists the role timezone", () => {
  assert.match(roleEditSource, /role_timezone/);
  assert.match(roleEditSource, /角色时区/);
  assert.match(roleSavePayloadSource, /role_timezone:\s*role\.role_timezone/);
});

test("Chat passes the authenticated display timezone into grouping and labels", () => {
  assert.match(chatSource, /displayTimezone/);
  assert.match(
    chatSource,
    /shouldShowMessageTimeSeparator\(messages,\s*index,\s*displayTimezone\)/,
  );
  assert.match(chatSource, /formatMessageTime\(msg\.timestamp,\s*displayTimezone\)/);
});

test("message grouping uses the persisted display timezone at local midnight", async () => {
  assert.match(
    groupingSource,
    /shouldShowMessageTimeSeparator\([\s\S]*?displayTimezone:\s*string/,
  );
  assert.match(
    groupingSource,
    /formatMessageTime\([\s\S]*?displayTimezone:\s*string/,
  );
  const { formatMessageTime, shouldShowMessageTimeSeparator } = await import(groupingUrl.href);
  const beforeShanghaiMidnight = Date.parse("2026-07-14T15:59:00Z") / 1000;
  const afterShanghaiMidnight = Date.parse("2026-07-14T16:01:00Z") / 1000;
  const messages = [
    { timestamp: beforeShanghaiMidnight },
    { timestamp: afterShanghaiMidnight },
  ];

  assert.equal(shouldShowMessageTimeSeparator(messages, 1, "Asia/Shanghai"), true);
  assert.equal(shouldShowMessageTimeSeparator(messages, 1, "America/New_York"), false);
  assert.equal(
    formatMessageTime(afterShanghaiMidnight, "Asia/Shanghai", new Date("2026-07-14T16:30:00Z")),
    "00:01",
  );
  assert.equal(
    formatMessageTime(afterShanghaiMidnight, "America/New_York", new Date("2026-07-14T16:30:00Z")),
    "12:01",
  );
});

test("message display preserves UTC facts across DST transitions", async () => {
  assert.match(
    groupingSource,
    /formatMessageTime\([\s\S]*?displayTimezone:\s*string/,
  );
  const { formatMessageTime, normalizeMessageTimestamp } = await import(groupingUrl.href);
  const beforeDstJumpSeconds = Date.parse("2026-03-08T06:59:59Z") / 1000;
  const afterDstJumpMilliseconds = Date.parse("2026-03-08T07:00:00Z");
  const now = new Date("2026-03-08T12:00:00Z");

  assert.equal(normalizeMessageTimestamp(beforeDstJumpSeconds), beforeDstJumpSeconds * 1000);
  assert.equal(normalizeMessageTimestamp(afterDstJumpMilliseconds), afterDstJumpMilliseconds);
  assert.equal(formatMessageTime(beforeDstJumpSeconds, "America/New_York", now), "01:59");
  assert.equal(formatMessageTime(afterDstJumpMilliseconds, "America/New_York", now), "03:00");
  assert.equal(formatMessageTime(afterDstJumpMilliseconds, "Asia/Shanghai", now), "15:00");
});
