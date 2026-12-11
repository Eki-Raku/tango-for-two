import { assert, test, chatApi, useChatStore } from "./chatStorePresence.support.mjs";

test("scheduled waiting time survives refresh recovery and presence polling", async () => {
  const until = Math.floor(Date.now() / 1000) + 3600;
  chatApi.fetchActiveReply = async () => ({ phase: "queued", job_id: 301,
    role_id: 10001, chapter_id: 3, lineage_id: "world-a", quiet_deferred_until: until });
  useChatStore.setState({ loadedRoleId: 10001, requestedRoleId: 10001,
    loadedChapterId: 3, requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "world-a", latestHistoryId: 1 } } });
  await useChatStore.getState().hydrateActiveReply(10001, 3);
  assert.equal(useChatStore.getState().isAwaitingHumanizedReply, true);
  assert.equal(useChatStore.getState().rolePresence.until, until);
  useChatStore.getState().applyRolePresenceStatus({ kind: "sleeping", activity: "睡觉" });
  assert.equal(useChatStore.getState().rolePresence.until, until);
  assert.match(useChatStore.getState().rolePresence.detail, /预计/);
});


test("watchdog preserves unknown task identity and stop eligibility after failed recovery", async () => {
  useChatStore.setState({ loadedRoleId: 10001, requestedRoleId: 10001,
    loadedChapterId: 3, requestedChapterId: 3,
    pendingReplyJobIds: [301], typingJobIds: [301], isAwaitingHumanizedReply: true,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "world-a", latestHistoryId: 1 } } });
  chatApi.fetchActiveReply = async () => { throw new Error("offline"); };
  await useChatStore.getState().hydrateActiveReply(10001, 3);
  useChatStore.getState().resolveStuckAwaiting();
  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, [301]);
  assert.equal(useChatStore.getState().isAwaitingHumanizedReply, true);
  assert.equal(useChatStore.getState().rolePresence.kind, "delayed");
  chatApi.fetchActiveReply = async () => ({ phase: "idle", job_id: null, chapter_id: 3 });
  await useChatStore.getState().hydrateActiveReply(10001, 3);
  assert.equal(useChatStore.getState().isAwaitingHumanizedReply, false);
  assert.equal(useChatStore.getState().rolePresence.kind, "available");
});


test("history recovery rereads an unread user row older than the visible tail", async () => {
  useChatStore.setState({ loadedRoleId: 10001, requestedRoleId: 10001,
    loadedChapterId: 3, requestedChapterId: 3,
    messages: [
      { id: "501", role: "user", content: "offline", timestamp: 1000, chapterId: 3, deliveryState: "sent", jobId: 77 },
      { id: "510", role: "assistant", content: "older delivery", timestamp: 1001, chapterId: 3 },
    ], pendingReplyJobIds: [77], isAwaitingHumanizedReply: true,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "world-a", latestHistoryId: 510 } } });
  let cursor;
  chatApi.fetchHistory = async (...args) => {
    cursor = args[4];
    return [{ id: 501, role: "user", message: "offline", timestamp: 1000,
      chapter_id: 3, job_id: 77, delivery_state: "failed" }];
  };
  await useChatStore.getState().reconcileHistory(10001, 3);
  assert.equal(cursor, 500);
  assert.equal(useChatStore.getState().messages.find(message => message.id === "501").deliveryState, "failed");
  assert.equal(useChatStore.getState().isAwaitingHumanizedReply, false);
});

for (const ack of [null, {}, { phase: "pending", job_id: null }, { phase: "idle", job_id: 301 }]) {
  test(`malformed active-reply snapshot cannot complete an accepted task: ${JSON.stringify(ack)}`, async () => {
    useChatStore.setState({ loadedRoleId: 10001, requestedRoleId: 10001,
      loadedChapterId: 3, requestedChapterId: 3,
      pendingReplyJobIds: [301], isAwaitingHumanizedReply: true,
      conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "world-a", latestHistoryId: 1 } } });
    chatApi.fetchActiveReply = async () => ack;
    await useChatStore.getState().hydrateActiveReply(10001, 3);
    assert.deepEqual(useChatStore.getState().pendingReplyJobIds, [301]);
    assert.equal(useChatStore.getState().isAwaitingHumanizedReply, true);
  });
}
