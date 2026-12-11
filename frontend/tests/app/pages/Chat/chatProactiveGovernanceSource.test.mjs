import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { readApiSource } from "../../../helpers/apiSourceForTests.mjs";
import { readChatStoreSource } from "../../../helpers/chatStoreSourceForTests.mjs";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";


const __dirname = dirname(fileURLToPath(import.meta.url));
const chatSource = [
  "../../../../app/pages/Chat/Chat.tsx",
  "../../../../app/pages/Chat/useChatProactiveFeedback.ts",
  "../../../../app/components/chat/proactiveFeedbackMeta.ts",
]
  .map((path) => readSourceFamily(join(__dirname, path), "utf8"))
  .join("\n");
const apiSource = readApiSource();
const storeSource = readChatStoreSource();


test("proactive reason is hidden until the user opens the low-presence control", () => {
  assert.match(chatSource, /aria-label="查看这次主动联系的原因与反馈"/);
  assert.match(chatSource, /setPendingProactiveFeedback/);
  assert.doesNotMatch(chatSource, /chat-proactive-contact-hint mb-1/);
});


test("proactive feedback exposes only executable user controls", () => {
  for (const label of ["少发这种", "不要再提这件事", "今天少联系", "暂停联系"]) {
    assert.match(chatSource, new RegExp(label));
  }
  assert.match(chatSource, /pendingProactiveFeedback\.capabilities\[action\]/);
  assert.match(apiSource, /export type ProactiveFeedbackCapabilities/);
  assert.match(storeSource, /proactive_feedback\?: ProactiveFeedbackCapabilities/);
  assert.doesNotMatch(chatSource, /final_rank|pick_reason|event_pool_event_id|Prompt/);
});


test("proactive feedback posts the event-owned timeline contract", () => {
  assert.match(apiSource, /export type ProactiveFeedbackAction/);
  assert.match(apiSource, /submitFeedback\(feedback: ProactiveFeedbackRequest/);
  assert.match(apiSource, /request<ProactiveFeedbackResponse>\("\/proactive\/feedback"/);
  assert.match(apiSource, /method: "POST"/);
  assert.match(chatSource, /proactiveApi\.submitFeedback/);
  assert.match(chatSource, /response\.status\s*!==\s*"applied"/);
  assert.match(storeSource, /proactiveEventId/);
  assert.match(storeSource, /chapterId/);
});
