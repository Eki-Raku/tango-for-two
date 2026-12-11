import { assert, after, afterEach, beforeEach, test, MemoryStorage, chatApi, setStoredAuthTokens, loadRuntimeConfig, useAuthStore, useChatStore, originalFetchHistory, originalAdvanceReadCursor, realtimeScopeSequence } from "../chatStoreSseCursor.support.mjs";

test("fresh history returns its persisted maximum id and read cursor uses that explicit anchor", async () => {
  chatApi.fetchHistory = async () => [
    { id: 41, role: "assistant", message: "older", timestamp: 1000 },
    { id: 47, role: "assistant", message: "newest", timestamp: 1001 },
  ];
  const readCalls = [];
  chatApi.advanceReadCursor = async (...args) => {
    readCalls.push(args);
    return { chapter_id: 3, lineage_id: "line-a", latest_visible_history_id: 47 };
  };
  useChatStore.setState({
    messages: [{ id: "999", role: "assistant", content: "other conversation", deliveryState: "sent" }],
    conversationScopeByRoleId: { 7: { chapterId: 3, lineageId: "line-a", latestHistoryId: 0 } },
  });

  const result = await useChatStore.getState().loadHistory(7, undefined, 3);
  assert.deepEqual(result, { status: "fresh_success", latestHistoryId: 47 });
  await useChatStore.getState().advanceReadCursorAfterFreshHistory(7, 3, result.latestHistoryId);

  assert.deepEqual(readCalls[0], [
    7,
    3,
    47,
    undefined,
    { expectedSessionId: "session-1" },
  ]);
});

test("stale read-cursor response cannot restore an old chapter or clear its unread badge", async () => {
  let resolveAdvance;
  chatApi.advanceReadCursor = () => new Promise((resolve) => {
    resolveAdvance = resolve;
  });
  useChatStore.setState({
    unreadByRoleId: { 7: 4 },
    conversationScopeByRoleId: {
      7: { chapterId: 3, lineageId: "line-old", latestHistoryId: 47 },
    },
  });

  const pending = useChatStore.getState().advanceReadCursorAfterFreshHistory(7, 3, 47);
  useChatStore.setState({
    unreadByRoleId: { 7: 9 },
    conversationScopeByRoleId: {
      7: { chapterId: 4, lineageId: "line-new", latestHistoryId: 52 },
    },
  });
  resolveAdvance({ chapter_id: 3, lineage_id: "line-old", latest_visible_history_id: 47 });
  await pending;

  assert.equal(useChatStore.getState().unreadByRoleId[7], 9);
  assert.deepEqual(useChatStore.getState().conversationScopeByRoleId[7], {
    chapterId: 4,
    lineageId: "line-new",
    latestHistoryId: 52,
  });
});

test("stale read-cursor response cannot restore an old lineage in the same chapter", async () => {
  let resolveAdvance;
  chatApi.advanceReadCursor = () => new Promise((resolve) => {
    resolveAdvance = resolve;
  });
  useChatStore.setState({
    unreadByRoleId: { 7: 4 },
    conversationScopeByRoleId: {
      7: { chapterId: 3, lineageId: "line-old", latestHistoryId: 47 },
    },
  });

  const pending = useChatStore.getState().advanceReadCursorAfterFreshHistory(7, 3, 47);
  useChatStore.setState({
    unreadByRoleId: { 7: 9 },
    conversationScopeByRoleId: {
      7: { chapterId: 3, lineageId: "line-new", latestHistoryId: 47 },
    },
  });
  resolveAdvance({ chapter_id: 3, lineage_id: "line-old", last_read_history_id: 47 });
  await pending;

  assert.equal(useChatStore.getState().unreadByRoleId[7], 9);
  assert.deepEqual(useChatStore.getState().conversationScopeByRoleId[7], {
    chapterId: 3,
    lineageId: "line-new",
    latestHistoryId: 47,
  });
});

test("only the newest read-cursor request may apply to the current scope", async () => {
  const resolvers = [];
  chatApi.advanceReadCursor = () => new Promise((resolve) => {
    resolvers.push(resolve);
  });
  useChatStore.setState({
    unreadByRoleId: { 7: 3 },
    conversationScopeByRoleId: {
      7: { chapterId: 3, lineageId: "line-a", latestHistoryId: 40 },
    },
  });

  const older = useChatStore.getState().advanceReadCursorAfterFreshHistory(7, 3, 47);
  const newer = useChatStore.getState().advanceReadCursorAfterFreshHistory(7, 3, 52);
  resolvers[1]({ chapter_id: 3, lineage_id: "line-a", latest_visible_history_id: 52 });
  await newer;
  resolvers[0]({ chapter_id: 3, lineage_id: "line-stale", latest_visible_history_id: 47 });
  await older;

  assert.equal(useChatStore.getState().unreadByRoleId[7], 0);
  assert.deepEqual(useChatStore.getState().conversationScopeByRoleId[7], {
    chapterId: 3,
    lineageId: "line-a",
    latestHistoryId: 52,
  });
});

test("read-cursor response cannot clear unread that arrived while the request was in flight", async () => {
  let resolveAdvance;
  chatApi.advanceReadCursor = () => new Promise((resolve) => {
    resolveAdvance = resolve;
  });
  useChatStore.setState({
    unreadByRoleId: { 7: 4 },
    conversationScopeByRoleId: {
      7: { chapterId: 3, lineageId: "line-a", latestHistoryId: 47 },
    },
  });

  const pending = useChatStore.getState().advanceReadCursorAfterFreshHistory(7, 3, 47);
  useChatStore.getState().markRealtimeUnread(7, "sse:new", 3, "line-a", 52);
  resolveAdvance({ chapter_id: 3, lineage_id: "line-a", latest_visible_history_id: 47 });
  await pending;

  assert.equal(useChatStore.getState().unreadByRoleId[7], 5);
  assert.deepEqual(useChatStore.getState().conversationScopeByRoleId[7], {
    chapterId: 3,
    lineageId: "line-a",
    latestHistoryId: 52,
  });
});

test("conversation draft migrates active chapter to a new chapter without overwriting its existing draft", () => {
  const activeKey = "7:line-a:3";
  const existingKey = "7:line-a:4";
  useChatStore.setState({ draftByConversationKey: { [activeKey]: "正在写", [existingKey]: "目标已有草稿" } });

  useChatStore.getState().migrateConversationDraft(activeKey, existingKey);

  assert.deepEqual(useChatStore.getState().draftByConversationKey, { [existingKey]: "目标已有草稿" });
});

test("reconcileHistory overlaps the latest persisted row so terminal delivery metadata can refresh", async () => {
  useChatStore.setState({
    messages: [
      { id: "40", role: "assistant", content: "existing", timestamp: 1000, deliveryState: "sent" },
      { id: "41", role: "user", content: "offline request", timestamp: 1001, deliveryState: "sent", jobId: 9 },
    ],
    loadedRoleId: 7,
    requestedRoleId: 7,
    pendingReplyJobIds: [9],
    typingJobIds: [9],
    isAwaitingHumanizedReply: true,
  });

  const calls = [];
  chatApi.fetchHistory = async (...args) => {
    calls.push(args);
    return [{
      id: 42,
      role: "assistant",
      message: "recovered",
      timestamp: 1002,
      humanized_reply_job_id: 9,
    }];
  };

  await useChatStore.getState().reconcileHistory(7);
  await useChatStore.getState().reconcileHistory(7);

  assert.equal(calls[0][4], 40);
  assert.equal(calls[1][4], 40); // Missing receipt still overlaps the latest user row.
  assert.equal(useChatStore.getState().messages.filter((message) => message.id === "42").length, 1);
  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, [9]);
  assert.deepEqual(useChatStore.getState().typingJobIds, []);
  assert.equal(useChatStore.getState().isAwaitingHumanizedReply, true);
});

test("shared-chat unread recovery keeps both equal-time parts, clears only the read role, and orders backfill", async () => {
  const timestamp = 1796094134.805;
  const user = { id: 32, role: "user", message: "问候", chapter_id: 12, message_cursor: 61, message_part: 0 };
  const reply = (id, message, message_cursor, message_part) =>
    ({ id, role: "assistant", message, timestamp, chapter_id: 12, message_cursor, message_part });
  const first = reply(33, "第一段", 62, 0);
  const second = reply(34, "第二段", 62, 1);
  const backfill = reply(35, "补录", 60, 0);
  const roleId = 581977690118005;
  let persisted = [user];
  const incremental = [], beforeReads = [];
  chatApi.fetchHistory = async (_role, before, _backend, _chapter, after) => {
    if (before !== undefined) {
      beforeReads.push(before);
      return [backfill];
    }
    if (after === undefined) return persisted;
    incremental.push(after);
    return persisted.filter(message => message.id > after);
  };
  await useChatStore.getState().loadHistory(roleId, undefined, 12);
  const summary = [
    { role_id: roleId, chapter_id: 12, lineage_id: "line-a", latest_visible_history_id: 34, unread_count: 2 },
    { role_id: 8, chapter_id: 13, lineage_id: "line-b", latest_visible_history_id: 29, unread_count: 3 },
  ];
  persisted = [user, first, second];
  useChatStore.getState().hydrateUnreadSummary(summary);
  assert.equal(useChatStore.getState().unreadByRoleId[roleId], 2);
  assert.deepEqual(useChatStore.getState().messages.map(message => message.id), ["32"]);
  await useChatStore.getState().reconcileHistory(roleId, 12);
  assert.deepEqual(incremental, [31]);
  assert.deepEqual(useChatStore.getState().messages.map(message => message.id), ["32", "33", "34"]);
  assert.equal(useChatStore.getState().messages[1].timestamp, useChatStore.getState().messages[2].timestamp);
  assert.deepEqual(useChatStore.getState().messages.slice(1).map(message => message.messagePart), [0, 1]);
  chatApi.advanceReadCursor = async (role, chapter, id) => {
    assert.deepEqual([role, chapter, id], [roleId, 12, 34]);
    return { chapter_id: chapter, lineage_id: "line-a", last_read_history_id: id };
  };
  await useChatStore.getState().advanceReadCursorAfterFreshHistory(roleId, 12, 34);
  assert.deepEqual(useChatStore.getState().unreadByRoleId, { [roleId]: 0, 8: 3 });

  persisted = [...persisted, backfill];
  await useChatStore.getState().reconcileHistory(roleId, 12);
  assert.deepEqual(useChatStore.getState().messages.map(message => message.id), ["35", "32", "33", "34"]);
  useChatStore.setState({ hasMore: true });
  await useChatStore.getState().loadMore(roleId, 12);
  assert.deepEqual(beforeReads, [32]);
  assert.deepEqual(useChatStore.getState().messages.map(message => message.id), ["35", "32", "33", "34"]);
  persisted = [backfill, user, first, second];
  await useChatStore.getState().loadHistory(roleId, undefined, 12);
  assert.deepEqual(useChatStore.getState().messages.map(message => message.id), ["35", "32", "33", "34"]);
});

test("live delivery of a newer part does not advance past a missing persisted part", async () => {
  const durable = (id) => ({ id, role: "assistant", message: String(id), chapter_id: 3 });
  chatApi.fetchHistory = async () => [durable(32)];
  await useChatStore.getState().loadHistory(7, undefined, 3);
  useChatStore.setState(state => ({
    messages: [...state.messages, { id: "35", role: "assistant", content: "较新的实时段", chapterId: 3 }],
  }));
  chatApi.fetchHistory = async (...args) => {
    assert.equal(args[4], 31);
    return [durable(32), durable(33), durable(35)];
  };
  await useChatStore.getState().reconcileHistory(7, 3);
  assert.deepEqual(useChatStore.getState().messages.map(message => message.id), ["32", "33", "35"]);
});

test("resume retries a failed first history read with the latest page", async () => {
  chatApi.fetchHistory = async () => { throw new Error("temporary IPC error"); };
  assert.deepEqual(await useChatStore.getState().loadHistory(7, undefined, 3), { status: "failed" });
  chatApi.fetchHistory = async (_role, before, _backend, chapter, after) => {
    assert.deepEqual([before, chapter, after], [undefined, 3, undefined]);
    return [{ id: 33, role: "assistant", message: "刚同步", chapter_id: 3 }];
  };
  await useChatStore.getState().reconcileHistory(7, 3);
  assert.deepEqual(useChatStore.getState().messages.map(message => message.id), ["33"]);
});

test("reconcileHistory never starts a forward scan from zero before the latest page loads", async () => {
  useChatStore.setState({
    messages: [],
    loadedRoleId: null,
    requestedRoleId: 7,
    loadedChapterId: null,
    requestedChapterId: 3,
    conversationScopeByRoleId: {
      7: { chapterId: 3, lineageId: "line-a", latestHistoryId: 0 },
    },
  });
  const calls = [];
  chatApi.fetchHistory = async (...args) => {
    calls.push(args);
    return [{ id: 1, role: "assistant", message: "oldest row", timestamp: 1, chapter_id: 3 }];
  };

  await useChatStore.getState().reconcileHistory(7, 3);

  assert.equal(calls.length, 0);
  assert.deepEqual(useChatStore.getState().messages, []);
});

test("reconcileHistory uses the resolved chapter for cursoring and ignores older chapter ids", async () => {
  useChatStore.setState({
    messages: [
      { id: "100", role: "assistant", content: "other branch", chapterId: 7, timestamp: 1000, deliveryState: "sent" },
      { id: "50", role: "assistant", content: "current branch", chapterId: 3, timestamp: 1001, deliveryState: "sent" },
    ],
    loadedRoleId: 7,
    requestedRoleId: 7,
    loadedChapterId: 3,
    requestedChapterId: 3,
  });

  const calls = [];
  chatApi.fetchHistory = async (...args) => {
    calls.push(args);
    return [];
  };

  await useChatStore.getState().reconcileHistory(7, 3);

  assert.equal(calls[0][4], 49);
});

test("reconcileHistory resolves the loaded chapter when the caller omits it", async () => {
  useChatStore.setState({
    messages: [
      { id: "40", role: "assistant", content: "existing", timestamp: 1000, deliveryState: "sent" },
    ],
    loadedRoleId: 7,
    requestedRoleId: 7,
    loadedChapterId: 3,
    requestedChapterId: 3,
  });

  const calls = [];
  chatApi.fetchHistory = async (...args) => {
    calls.push(args);
    return [{ id: 42, role: "assistant", message: "recovered", timestamp: 1002 }];
  };

  await useChatStore.getState().reconcileHistory(7);

  assert.equal(calls[0][3], 3);
  assert.equal(useChatStore.getState().messages.some((message) => message.id === "42"), true);
});

test("an unread summary response started before SSE cannot overwrite newer realtime state", () => {
  useChatStore.setState({
    unreadByRoleId: { 7: 1 },
    conversationScopeByRoleId: {
      7: { chapterId: 3, lineageId: "line-a", latestHistoryId: 47 },
    },
  });
  const token = useChatStore.getState().beginUnreadSummaryHydration();

  useChatStore.getState().markRealtimeUnread(7, "sse:hydration-new", 3, "line-a", 52);
  useChatStore.getState().hydrateUnreadSummary([
    {
      role_id: 7,
      chapter_id: 3,
      lineage_id: "line-a",
      latest_visible_history_id: 47,
      unread_count: 1,
    },
  ], token);

  assert.equal(useChatStore.getState().unreadByRoleId[7], 2);
  assert.deepEqual(useChatStore.getState().conversationScopeByRoleId[7], {
    chapterId: 3,
    lineageId: "line-a",
    latestHistoryId: 52,
  });
});

test("history reconciliation does not invalidate an unread summary for the same scope", async () => {
  useChatStore.setState({
    unreadByRoleId: { 7: 4 },
    conversationScopeByRoleId: {
      7: { chapterId: 3, lineageId: "line-a", latestHistoryId: 47 },
    },
    loadedRoleId: 7,
    requestedRoleId: 7,
    loadedChapterId: 3,
    requestedChapterId: 3,
  });
  chatApi.fetchHistory = async () => [];
  const token = useChatStore.getState().beginUnreadSummaryHydration();

  await useChatStore.getState().reconcileHistory(7, 3);
  useChatStore.getState().hydrateUnreadSummary([
    {
      role_id: 7,
      chapter_id: 3,
      lineage_id: "line-a",
      latest_visible_history_id: 47,
      unread_count: 0,
    },
  ], token);

  assert.equal(useChatStore.getState().unreadByRoleId[7], 0);
});

