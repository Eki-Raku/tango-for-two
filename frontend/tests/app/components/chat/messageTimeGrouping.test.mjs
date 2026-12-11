import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const groupingUrl = new URL("../../../../app/components/chat/messageTimeGrouping.ts", import.meta.url);
const chatSource = readSourceFamily(new URL("../../../../app/pages/Chat/Chat.tsx", import.meta.url), "utf8");

test("message timeline starts with an anchor and splits only after a strict five-minute gap", async () => {
  assert.equal(existsSync(fileURLToPath(groupingUrl)), true, "message time grouping helper is missing");
  const { shouldShowMessageTimeSeparator } = await import(groupingUrl.href);
  const base = Date.parse("2026-07-14T14:00:00+08:00") / 1000;

  assert.equal(shouldShowMessageTimeSeparator([{ timestamp: base }], 0), true);
  assert.equal(shouldShowMessageTimeSeparator([{ timestamp: base }, { timestamp: base + 300 }], 1), false);
  assert.equal(shouldShowMessageTimeSeparator([{ timestamp: base }, { timestamp: base + 301 }], 1), true);
});

test("message timeline accepts epoch seconds or milliseconds and always splits across local dates", async () => {
  const { normalizeMessageTimestamp, shouldShowMessageTimeSeparator } = await import(groupingUrl.href);
  const beforeMidnightMs = Date.parse("2026-07-14T23:59:00+08:00");
  const afterMidnightSeconds = Date.parse("2026-07-15T00:01:00+08:00") / 1000;

  assert.equal(normalizeMessageTimestamp(beforeMidnightMs), beforeMidnightMs);
  assert.equal(normalizeMessageTimestamp(afterMidnightSeconds), afterMidnightSeconds * 1000);
  assert.equal(
    shouldShowMessageTimeSeparator(
      [{ timestamp: beforeMidnightMs }, { timestamp: afterMidnightSeconds }],
      1,
    ),
    true,
  );
  assert.equal(shouldShowMessageTimeSeparator([{ timestamp: undefined }], 0), false);
});

test("message time labels follow compact chat-app conventions", async () => {
  const { formatMessageTime } = await import(groupingUrl.href);
  const now = new Date("2026-07-14T18:00:00+08:00");

  assert.equal(formatMessageTime(Date.parse("2026-07-14T14:32:00+08:00"), "Asia/Shanghai", now), "14:32");
  assert.equal(formatMessageTime(Date.parse("2026-07-13T14:32:00+08:00"), "Asia/Shanghai", now), "昨天 14:32");
  assert.equal(formatMessageTime(Date.parse("2026-06-08T09:05:00+08:00"), "Asia/Shanghai", now), "6月8日 09:05");
  assert.equal(formatMessageTime(Date.parse("2025-12-31T23:59:00+08:00"), "Asia/Shanghai", now), "2025年12月31日 23:59");
  assert.equal(formatMessageTime(undefined, "Asia/Shanghai", now), "");
});

test("chat renders semantic time anchors and breaks avatar runs at timeline boundaries", () => {
  assert.match(chatSource, /shouldShowMessageTimeSeparator\(messages,\s*index,\s*displayTimezone\)/);
  assert.match(chatSource, /formatMessageTime\(msg\.timestamp,\s*displayTimezone\)/);
  assert.match(chatSource, /<time[^>]+dateTime=/);
  // G-H2：时间戳之后的第一条消息总是新组组首，重新显示头像。
  assert.match(chatSource, /isFirstMessageInGroup\(messages,\s*index\)\s*\|\|\s*showTimeSeparator/);
});
