import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { readChatStoreSource } from "../../helpers/chatStoreSourceForTests.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const storeSource = readChatStoreSource();
const apiSource = readFileSync(resolve(__dirname, "../../../app/lib/api/chat.ts"), "utf8");

test("chat API uses queued humanized reply ack contract", () => {
  const chatApiSource = apiSource.match(/export const chatApi[\s\S]*?export const scheduleApi/)?.[0] ?? "";
  assert.match(apiSource, /export type QueuedChatAck/);
  assert.match(apiSource, /phase: "queued"/);
  assert.match(apiSource, /request<ChatSendAck>\("\/chat\/send"/);
  assert.match(apiSource, /phase: "stopped"/);
  assert.doesNotMatch(chatApiSource, /timezone_name:\s*getClientTimezoneName\(\)/);
  assert.doesNotMatch(apiSource, /request<string \| string\[]>\("\/chat\/send"/);
});

test("non-preset sendMessage does not append assistant messages from POST response", () => {
  assert.match(storeSource, /queuedAck/);
  assert.match(storeSource, /user_message_id/);
  assert.match(storeSource, /isOptimistic: false/);
  assert.doesNotMatch(storeSource, /assistantMessages/);
  assert.doesNotMatch(storeSource, /Array\.isArray\(reply\)/);
});

test("assistant delivery is event-owned and deduped by stable backend ids", () => {
  assert.match(storeSource, /appendHumanizedReplyPart/);
  assert.match(storeSource, /HumanizedReplyPartEvent/);
  assert.match(storeSource, /seenEventIds/);
  assert.match(storeSource, /history_id/);
  assert.match(storeSource, /Number\(payload\.role_id\) !== roleId/);
});

test("chat store reconciles history and recovers stuck awaiting (C2/D)", () => {
  // C2：补拉历史作为真相来源
  assert.match(storeSource, /reconcileHistory/);
  // D：失败终态复位 + 看门狗兜底
  assert.match(storeSource, /HumanizedReplyFailedEvent/);
  assert.match(storeSource, /markHumanizedReplyFailed/);
  assert.match(storeSource, /resolveStuckAwaiting/);
});
