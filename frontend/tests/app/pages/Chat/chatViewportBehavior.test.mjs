import assert from "node:assert/strict";
import test from "node:test";

import {
  mergePendingReadCursor,
  shouldFlushPendingReadCursor,
  shouldTreatAssistantMessageAsNew,
} from "../../../../app/pages/Chat/chatViewportBehavior.ts";

const activeScope = { roleId: 7, chapterId: 12 };

test("pending read cursors advance monotonically within the active conversation", () => {
  const current = { roleId: 7, chapterId: 12, latestHistoryId: 105 };

  assert.deepEqual(mergePendingReadCursor(current, {
    roleId: 7,
    chapterId: 12,
    latestHistoryId: 104,
  }, activeScope), current);

  assert.deepEqual(mergePendingReadCursor(current, {
    roleId: 7,
    chapterId: 12,
    latestHistoryId: 106,
  }, activeScope), {
    roleId: 7,
    chapterId: 12,
    latestHistoryId: 106,
  });
});

test("pending read cursors cannot cross the active role or chapter", () => {
  assert.equal(mergePendingReadCursor({
    roleId: 7,
    chapterId: 11,
    latestHistoryId: 105,
  }, null, activeScope), null);

  assert.equal(mergePendingReadCursor(null, {
    roleId: 7,
    chapterId: 11,
    latestHistoryId: 106,
  }, activeScope), null);

  assert.equal(mergePendingReadCursor(null, {
    roleId: 8,
    chapterId: 12,
    latestHistoryId: 106,
  }, activeScope), null);
});

test("an unresolved cursor adopts the active chapter before it can flush", () => {
  assert.deepEqual(mergePendingReadCursor({
    roleId: 7,
    chapterId: undefined,
    latestHistoryId: 105,
  }, null, activeScope), {
    roleId: 7,
    chapterId: 12,
    latestHistoryId: 105,
  });
});

test("read cursors flush only after the conversation is visible and pinned", () => {
  assert.equal(shouldFlushPendingReadCursor({ pageVisible: true, isAtBottom: true }), true);
  assert.equal(shouldFlushPendingReadCursor({ pageVisible: false, isAtBottom: true }), false);
  assert.equal(shouldFlushPendingReadCursor({ pageVisible: true, isAtBottom: false }), false);
});

test("out-of-order appended SSE messages remain new without reviving prepended history", () => {
  assert.equal(shouldTreatAssistantMessageAsNew({
    messageId: "104",
    source: "humanized_reply",
    messageIndex: 4,
    lastSeenMessageIndex: 3,
    previousLatestHistoryId: 105,
  }), true);

  assert.equal(shouldTreatAssistantMessageAsNew({
    messageId: "104",
    source: "proactive_contact",
    messageIndex: 0,
    lastSeenMessageIndex: 3,
    previousLatestHistoryId: 105,
  }), false);

  assert.equal(shouldTreatAssistantMessageAsNew({
    messageId: "106",
    source: "history",
    messageIndex: 4,
    lastSeenMessageIndex: 3,
    previousLatestHistoryId: 105,
  }), true);
});
