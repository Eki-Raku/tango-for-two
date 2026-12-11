import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readApiSource } from "../../helpers/apiSourceForTests.mjs";
import { readSourceFamily } from "../../helpers/readSourceFamily.mjs";

const apiSource = readApiSource();
const chatStoreSource = readSourceFamily(
  new URL("../../../app/stores/chatStore.ts", import.meta.url),
  "utf8",
);

test("business requests rely on persisted time authorities instead of browser timezone", () => {
  const chatBody = apiSource.match(/sendMessage[\s\S]*?deleteFailedMessage/)?.[0] ?? "";
  const memoryBody = apiSource.match(/export const memoryApi[\s\S]*?forgetMemory/)?.[0] ?? "";

  assert.doesNotMatch(chatBody, /timezone_name:\s*getClientTimezoneName\(\)/);
  assert.doesNotMatch(memoryBody, /sync[\s\S]*timezone_name:\s*getClientTimezoneName\(\)/);
  assert.doesNotMatch(memoryBody, /generateDiary[\s\S]*timezone_name:\s*getClientTimezoneName\(\)/);
});

test("history and SSE contracts retain timestamps", () => {
  const historyType = apiSource.match(/export type HistoryMessage[\s\S]*?};/)?.[0] ?? "";
  assert.match(historyType, /timestamp\?:\s*number/);
  assert.match(historyType, /humanized_reply_job_id\?:\s*number/);
  assert.match(chatStoreSource, /appendHumanizedReplyPart[\s\S]*timestamp:\s*payload\.timestamp/);
  assert.match(chatStoreSource, /appendProactiveMessage[\s\S]*timestamp:\s*payload\.timestamp/);
});
