import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

import {
  failedMessageReplyFailed,
  failedMessageNoticeText,
  findRecoverableFailedMessage,
  parseFailedMessageRecovery,
  resolveFailedMessageRecovery,
} from "../../../../app/pages/Chat/failedMessageRecovery.ts";


const failedUserMessage = {
  id: "456",
  role: "user",
  content: "还没有收到回复",
  deliveryState: "failed",
};

// 已入队后生成失败：持久消息编号 + 回复任务身份。
const failedReplyMessage = {
  ...failedUserMessage,
  id: "458",
  jobId: 77,
};


test("failed-message recovery accepts only exact positive integer query ids", () => {
  assert.deepEqual(
    parseFailedMessageRecovery("?role_id=11&failed_message_id=456"),
    { roleId: 11, messageId: 456 },
  );
  for (const search of [
    "",
    "?role_id=0&failed_message_id=456",
    "?role_id=-1&failed_message_id=456",
    "?role_id=11.5&failed_message_id=456",
    "?role_id=11&failed_message_id=0",
    "?role_id=11&failed_message_id=4e2",
    "?role_id=true&failed_message_id=456",
    "?role_id=11&failed_message_id=9007199254740992",
  ]) {
    assert.equal(parseFailedMessageRecovery(search), null, search);
  }
});


test("only the exact failed user message in the intended current role is recoverable", () => {
  const intent = { roleId: 11, messageId: 456 };
  assert.deepEqual(
    findRecoverableFailedMessage([failedUserMessage], intent, 11),
    { id: "456", content: "还没有收到回复", replyFailed: false },
  );
  assert.equal(findRecoverableFailedMessage([failedUserMessage], intent, 12), null);
  assert.equal(findRecoverableFailedMessage([
    { ...failedUserMessage, role: "assistant" },
  ], intent, 11), null);
  assert.equal(findRecoverableFailedMessage([
    { ...failedUserMessage, deliveryState: "sent" },
  ], intent, 11), null);
  assert.equal(findRecoverableFailedMessage([
    { ...failedUserMessage, id: "457" },
  ], intent, 11), null);
});


test("orchestration activates the intended role before inspecting history", () => {
  assert.deepEqual(resolveFailedMessageRecovery({
    intent: { roleId: 11, messageId: 456 },
    currentRoleId: 12,
    loadedRoleId: 12,
    historyPending: false,
    messages: [failedUserMessage],
  }), { kind: "activate", roleId: 11 });
});


test("orchestration waits for exact-role history then opens only the existing dialog", () => {
  const intent = { roleId: 11, messageId: 456 };
  assert.deepEqual(resolveFailedMessageRecovery({
    intent,
    currentRoleId: 11,
    loadedRoleId: 12,
    historyPending: false,
    messages: [failedUserMessage],
  }), { kind: "wait" });
  assert.deepEqual(resolveFailedMessageRecovery({
    intent,
    currentRoleId: 11,
    loadedRoleId: 11,
    historyPending: true,
    messages: [failedUserMessage],
  }), { kind: "wait" });
  assert.deepEqual(resolveFailedMessageRecovery({
    intent,
    currentRoleId: 11,
    loadedRoleId: 11,
    historyPending: false,
    messages: [failedUserMessage],
  }), {
    kind: "open",
    message: { id: "456", content: "还没有收到回复", replyFailed: false },
  });
});


test("delivered messages with a reply job are reported as reply-generation failures", () => {
  const intent = { roleId: 11, messageId: 458 };
  assert.deepEqual(
    findRecoverableFailedMessage([failedReplyMessage], intent, 11),
    { id: "458", content: "还没有收到回复", replyFailed: true },
  );
  // 只是本地乐观消息（没有持久编号或任务身份）仍按“没有发送成功”处理。
  assert.equal(
    failedMessageReplyFailed({ ...failedUserMessage, id: "pending-user", enqueueRejected: true }),
    false,
  );
  assert.equal(
    failedMessageReplyFailed({ ...failedUserMessage, id: "pending-user" }),
    false,
  );
  assert.equal(failedMessageReplyFailed(failedUserMessage), false);
  assert.equal(failedMessageReplyFailed(failedReplyMessage), true);
});


test("resolved or missing messages fail closed without automatic recovery", () => {
  const intent = { roleId: 11, messageId: 456 };
  for (const messages of [[], [{ ...failedUserMessage, deliveryState: "sent" }]]) {
    assert.deepEqual(resolveFailedMessageRecovery({
      intent,
      currentRoleId: 11,
      loadedRoleId: 11,
      historyPending: false,
      historyRefreshed: false,
      messages,
    }), { kind: "refresh", roleId: 11 });
    assert.deepEqual(resolveFailedMessageRecovery({
      intent,
      currentRoleId: 11,
      loadedRoleId: 11,
      historyPending: false,
      historyRefreshed: true,
      messages,
    }), { kind: "ignore" });
  }
});


test("Chat consumes the recovery intent through role activation and the existing dialog", () => {
  const source = readSourceFamily(
    new URL("../../../../app/pages/Chat/Chat.tsx", import.meta.url),
    "utf8",
  );

  assert.match(source, /useLocation\(\)/);
  assert.match(source, /parseFailedMessageRecovery\(location\.search\)/);
  assert.match(source, /resolveFailedMessageRecovery\(\{/);
  assert.match(source, /const liveRecoveryHistory = useChatStore\.getState\(\)/);
  assert.match(source, /historyPending:\s*liveRecoveryHistory\.isBooting\s*\|\|\s*liveRecoveryHistory\.refreshing/);
  assert.match(source, /messages:\s*liveRecoveryHistory\.messages/);
  assert.match(source, /activateRole\(decision\.roleId, config\.backendPath\)/);
  assert.match(source, /decision\.kind === "refresh"/);
  assert.match(source, /loadHistory\(decision\.roleId/);
  assert.match(source, /result\.status === "fresh_success"/);
  assert.match(source, /setPendingFailedMessage\(decision\.message\)/);
  assert.match(source, /navigate\(location\.pathname, \{ replace: true \}\)/);
  assert.doesNotMatch(source, /decision\.kind === "open"[\s\S]{0,500}retryMessage\(/);
  assert.doesNotMatch(source, /decision\.kind === "open"[\s\S]{0,500}deleteFailedMessage\(/);
});
test("the chat page tells an unsent message apart from a failed reply", () => {
  const chatViewSource = readSourceFamily(new URL("../../../../app/pages/Chat/ChatView.tsx", import.meta.url), "utf8");
  // 入队被拒仍说“没有发送成功”，入口按钮明确“处理发送失败”并要求“重新发送”。
  assert.equal(failedMessageNoticeText({ id: "pending", content: "", replyFailed: false }).title, "这条消息没有发送成功");
  assert.match(chatViewSource, /重新发送/);
  assert.match(chatViewSource, /处理发送失败的消息/);
  assert.match(chatViewSource, /发送失败，点击处理/);
  // 已送达但回复生成失败：入口按钮明确“处理回复失败”，弹窗说明消息已送达，操作是“重试回复”。
  const replyCopy = failedMessageNoticeText({ id: "458", content: "", replyFailed: true });
  assert.equal(replyCopy.title, "暂时未收到回复");
  assert.match(replyCopy.description, /你的消息已经送达/);
  assert.match(chatViewSource, /title=\{failedNotice.title\}/);
  assert.match(chatViewSource, /description=\{failedNotice.description\}/);
  assert.match(chatViewSource, /重试回复/);
  assert.match(chatViewSource, /处理回复失败的消息/);
  assert.match(chatViewSource, /回复失败，点击处理/);
  assert.match(chatViewSource, /failedMessageReplyFailed\(msg\)/);
});

test("persisted budget rejection remains distinguishable when reopening recovery", () => {
  const message = { ...failedReplyMessage, replyErrorCode: "LLM-2006" };
  assert.equal(findRecoverableFailedMessage([message], { roleId: 11, messageId: 458 }, 11).errorCode, "LLM-2006");
});

test("persisted timeout explains the failed reply without offering automatic resend", () => {
  const message = { ...failedReplyMessage, replyErrorCode: "LLM-3001" };
  const recovery = findRecoverableFailedMessage([message], { roleId: 11, messageId: 458 }, 11);
  assert.equal(recovery.errorCode, "LLM-3001");
  const copy = failedMessageNoticeText(recovery);
  assert.equal(copy.title, "这次回复等待超时");
  assert.match(copy.description, /等待超时/);
  assert.match(copy.description, /你的消息已经送达/);
  assert.match(copy.description, /稍后重试/);
  assert.doesNotMatch(copy.description, /模型|生成/);
  assert.doesNotMatch(copy.description, /已退款|没有收费|自动重试|重新发送/);
});

test("unknown error text stays private and does not change failed-send semantics", () => {
  for (const code of [undefined, "__proto__", "LLM-3001 secret-token"]) {
    const copy = failedMessageNoticeText({ id: "458", content: "", replyFailed: true, errorCode: code });
    assert.equal(copy.title, "暂时未收到回复");
    assert.doesNotMatch(copy.description, /secret-token|__proto__/);
  }
  assert.equal(failedMessageNoticeText({ id: "pending", content: "", replyFailed: false, errorCode: "LLM-3001" }).title, "这条消息没有发送成功");
  assert.equal(failedMessageNoticeText({ id: "458", content: "", replyFailed: true, errorCode: "LLM-2006" }).title, "上次回复因额度不足暂停");
});


test("unknown local reply asks before generating a new result", () => {
  const message = { ...failedReplyMessage, replyErrorCode: "LOCAL_REPLY_UNCERTAIN" };
  const notice = findRecoverableFailedMessage([message], { roleId: 11, messageId: 458 }, 11);
  assert.equal(notice.replyFailed, true);
  assert.match(failedMessageNoticeText(notice).description, /可能产生新的用量/);
});

test("a confirmed shared failure offers an explicit retry of the same delivered message", () => {
  const message = { ...failedReplyMessage, replyErrorCode: "SHARED_REPLY_FAILED" };
  const notice = findRecoverableFailedMessage([message], { roleId: 11, messageId: 458 }, 11);
  assert.equal(notice.id, message.id);
  assert.equal(notice.replyFailed, true);
  assert.match(failedMessageNoticeText(notice).description, /沿用这条消息.*可能产生新的用量/);
});
