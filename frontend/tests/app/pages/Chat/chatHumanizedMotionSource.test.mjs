import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";
import { failedMessageNoticeText } from "../../../../app/pages/Chat/failedMessageRecovery.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const chatSource = readSourceFamily(resolve(__dirname, "../../../../app/pages/Chat/Chat.tsx"), "utf8");
const mainLayoutSource = readSourceFamily(resolve(__dirname, "../../../../app/components/layout/MainLayout.tsx"), "utf8");
const rowSource = readFileSync(resolve(__dirname, "../../../../app/pages/Chat/ChatTranscriptRow.tsx"), "utf8");
const cssSource = readSourceFamily(resolve(__dirname, "../../../../app/styles/t2-effects.css"), "utf8");

test("chat motion uses intentional message choreography rather than instant bubbles", () => {
  assert.match(chatSource, /import \{ AnimatePresence, useReducedMotion \} from "framer-motion"/);
  assert.match(chatSource, /<AnimatePresence key=\{searchActive \? "search" : "live"\} initial=\{false\}/);
  assert.match(chatSource, /layout=\{searchActive \|\| windowed \? false : "position"\}/);
  assert.match(chatSource, /initial=\{reducedMotion \|\| searchActive \|\| windowed \? false : \{ opacity: 0, y: 6 \}\}/);
  assert.match(chatSource, /chat-message-orbit/);
  assert.match(chatSource, /duration: reducedMotion \|\| searchActive \|\| windowed \? 0 : 0\.18/);
  assert.doesNotMatch(chatSource, /type:\s*["']spring["']/);
});

test("queued humanized replies do not explain backend waiting in the conversation flow", () => {
  assert.doesNotMatch(chatSource, /humanized-waiting-panel/);
  assert.doesNotMatch(chatSource, /humanized-waiting-dot/);
  assert.doesNotMatch(chatSource, /还没看见/);
  assert.doesNotMatch(chatSource, /自然回复/);
  assert.doesNotMatch(cssSource, /humanized-waiting-panel/);
  assert.doesNotMatch(cssSource, /humanized-waiting-dot/);
});

test("top role notch only shows typing after the backend emits the typing signal", () => {
  assert.match(mainLayoutSource, /selectIsRoleTyping/);
  assert.match(mainLayoutSource, /roleStatusKind = isRoleTyping \? "typing"/);
  assert.doesNotMatch(mainLayoutSource, /稍后回复/);
  assert.doesNotMatch(mainLayoutSource, /selectIsAwaitingHumanizedReply/);
});

test("failed user messages place the decision icon on the left side of the user bubble", () => {
  const rowIndex = rowSource.indexOf("<motion.div");
  const failedButtonIndex = rowSource.indexOf("chat-message-retry-button", rowIndex);
  const bubbleIndex = rowSource.indexOf("<article", rowIndex);
  const sideActionIndex = rowSource.lastIndexOf(
    'chat-message-side-action" data-side="left"',
    failedButtonIndex,
  );

  assert.notEqual(rowIndex, -1);
  assert.notEqual(failedButtonIndex, -1);
  assert.notEqual(bubbleIndex, -1);
  assert.ok(sideActionIndex >= rowIndex);
  assert.ok(sideActionIndex < failedButtonIndex);
  assert.ok(failedButtonIndex < bubbleIndex);
  assert.match(chatSource, /处理发送失败的消息/);
  assert.match(chatSource, /处理回复失败的消息/);
});

test("failed user messages open a retry/delete decision dialog instead of retrying directly", () => {
  const failedButtonIndex = rowSource.indexOf('chat-message-side-action" data-side="left"');
  const failedButtonBlock = rowSource.slice(failedButtonIndex, failedButtonIndex + 600);
  const dialogIndex = chatSource.indexOf("<ThemedDialog");
  const dialogBlock = chatSource.slice(dialogIndex, chatSource.indexOf("</ThemedDialog>", dialogIndex));

  assert.notEqual(failedButtonIndex, -1);
  assert.notEqual(dialogIndex, -1);
  assert.match(chatSource, /pendingFailedMessage/);
  assert.match(failedButtonBlock, /openFailure/);
  assert.match(chatSource, /openFailure: setPendingFailedMessage/);
  assert.doesNotMatch(failedButtonBlock, /retryMessage/);
  assert.match(dialogBlock, /重新发送/);
  assert.match(dialogBlock, /删除消息/);
});

test("budget failures retain retry alongside usage navigation after capacity recovers", () => {
  const start = chatSource.indexOf("<ThemedDialog");
  const dialog = chatSource.slice(start, chatSource.indexOf("</ThemedDialog>", start));
  assert.match(dialog, /onConfirm=\{handleRetryFailedMessage\}/);
  assert.match(chatSource, /failedMessageNoticeText\(pendingFailedMessage\)/);
  assert.match(dialog, /title=\{failedNotice.title\}/);
  assert.match(dialog, /description=\{failedNotice.description\}/);
  assert.deepEqual(failedMessageNoticeText({ id: "failed", content: "", replyFailed: true, errorCode: "LLM-2006" }), {
    title: "上次回复因额度不足暂停",
    description: "你的消息已经送达。额度恢复后可重试。",
  });
  assert.match(dialog, /navigate\("\/settings\?tab=usage"\)/);
  assert.match(dialog, /查看用量/);
});
