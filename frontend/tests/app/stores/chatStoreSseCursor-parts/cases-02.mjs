import { assert, after, afterEach, beforeEach, test, MemoryStorage, chatApi, setStoredAuthTokens, loadRuntimeConfig, useAuthStore, useChatStore, originalFetchHistory, originalAdvanceReadCursor, realtimeScopeSequence } from "../chatStoreSseCursor.support.mjs";

test("unread deduplicates the same persisted history fact across transport event ids", () => {
  useChatStore.getState().setRealtimeEventScope("https://backend-history", "account-history", "session-history");
  useChatStore.setState({
    unreadByRoleId: {},
    conversationScopeByRoleId: {
      7007: { chapterId: 303, lineageId: "line-live", latestHistoryId: 41 },
    },
  });

  const first = useChatStore.getState().markRealtimeUnread(7007, "transport:first", 303, "line-live", 52);
  const duplicate = useChatStore.getState().markRealtimeUnread(7007, "transport:replay", 303, "line-live", 52);

  assert.equal(first, true);
  assert.equal(duplicate, false);
  assert.equal(useChatStore.getState().unreadByRoleId[7007], 1);
});

test("read cursor cannot clear unread without a history id that arrived in flight", async () => {
  let resolveAdvance;
  chatApi.advanceReadCursor = () => new Promise((resolve) => {
    resolveAdvance = resolve;
  });
  useChatStore.setState({
    unreadByRoleId: { 7007: 1 },
    conversationScopeByRoleId: {
      7007: { chapterId: 303, lineageId: "line-live", latestHistoryId: 47 },
    },
  });

  const pending = useChatStore.getState().advanceReadCursorAfterFreshHistory(7007, 303, 47);
  const marked = useChatStore.getState().markRealtimeUnread(
    7007,
    "missing-history:new-fact",
    303,
    "line-live",
  );
  resolveAdvance({ chapter_id: 303, lineage_id: "line-live", last_read_history_id: 47 });
  await pending;

  assert.equal(marked, true);
  assert.equal(useChatStore.getState().unreadByRoleId[7007], 2);
});

test("read-cursor success seeds scope when the local lineage is still unknown", async () => {
  chatApi.advanceReadCursor = async () => ({
    chapter_id: 303,
    lineage_id: "line-from-server",
    last_read_history_id: 47,
  });
  useChatStore.setState({
    unreadByRoleId: { 7007: 3 },
    conversationScopeByRoleId: {
      7007: { chapterId: 303, lineageId: null, latestHistoryId: 41 },
    },
  });

  await useChatStore.getState().advanceReadCursorAfterFreshHistory(7007, 303, 47);

  assert.equal(useChatStore.getState().unreadByRoleId[7007], 0);
  assert.deepEqual(useChatStore.getState().conversationScopeByRoleId[7007], {
    chapterId: 303,
    lineageId: "line-from-server",
    latestHistoryId: 47,
  });
});

test("read-cursor success can create the local scope after fresh history before unread-summary arrives", async () => {
  chatApi.advanceReadCursor = async () => ({
    chapter_id: 404,
    lineage_id: "line-boot",
    last_read_history_id: 52,
  });
  useChatStore.setState({
    unreadByRoleId: { 8008: 2 },
    conversationScopeByRoleId: {},
  });

  await useChatStore.getState().advanceReadCursorAfterFreshHistory(8008, 404, 52);

  assert.equal(useChatStore.getState().unreadByRoleId[8008], 0);
  assert.deepEqual(useChatStore.getState().conversationScopeByRoleId[8008], {
    chapterId: 404,
    lineageId: "line-boot",
    latestHistoryId: 52,
  });
});

test("unscoped realtime unread cannot establish a conversation branch before durable history", () => {
  useChatStore.setState({
    unreadByRoleId: {},
    conversationScopeByRoleId: {},
  });

  const marked = useChatStore.getState().markRealtimeUnread(
    8008,
    "sse:unknown-branch-before-summary",
    505,
    "line-foreign",
    70,
  );

  assert.equal(marked, true);
  assert.equal(useChatStore.getState().unreadByRoleId[8008], 1);
  assert.equal(useChatStore.getState().conversationScopeByRoleId[8008], undefined);
});

test("fresh history adopts the loaded chapter into conversation scope for later SSE unread", async () => {
  chatApi.fetchHistory = async () => [
    { id: 60, role: "assistant", message: "latest page", timestamp: 2000, chapter_id: 404 },
  ];
  useChatStore.setState({
    unreadByRoleId: {},
    conversationScopeByRoleId: {},
    loadedRoleId: null,
    requestedRoleId: null,
    loadedChapterId: null,
    requestedChapterId: null,
  });

  const result = await useChatStore.getState().loadHistory(8008, undefined, 404);
  assert.deepEqual(result, { status: "fresh_success", latestHistoryId: 60 });
  assert.deepEqual(useChatStore.getState().conversationScopeByRoleId[8008], {
    chapterId: 404,
    lineageId: null,
    latestHistoryId: 60,
  });

  const marked = useChatStore.getState().markRealtimeUnread(
    8008,
    "sse:after-fresh-history",
    404,
    "line-boot",
    61,
  );

  assert.equal(marked, true);
  assert.equal(useChatStore.getState().unreadByRoleId[8008], 1);
  assert.deepEqual(useChatStore.getState().conversationScopeByRoleId[8008], {
    chapterId: 404,
    lineageId: "line-boot",
    latestHistoryId: 61,
  });
});

test("fresh history chapter switch replaces a stale conversation scope chapter", async () => {
  chatApi.fetchHistory = async () => [
    { id: 70, role: "assistant", message: "branch head", timestamp: 3000, chapter_id: 505 },
  ];
  useChatStore.setState({
    unreadByRoleId: {},
    conversationScopeByRoleId: {
      9009: { chapterId: 303, lineageId: "line-old", latestHistoryId: 47 },
    },
    loadedRoleId: 9009,
    requestedRoleId: 9009,
    loadedChapterId: 505,
    requestedChapterId: 505,
  });

  const result = await useChatStore.getState().loadHistory(9009, undefined, 505);
  assert.deepEqual(result, { status: "fresh_success", latestHistoryId: 70 });
  assert.deepEqual(useChatStore.getState().conversationScopeByRoleId[9009], {
    chapterId: 505,
    lineageId: null,
    latestHistoryId: 70,
  });
});

test("live reply parts match an open chat whose scope has chapter but no lineage yet", () => {
  useChatStore.setState({
    messages: [],
    loadedRoleId: 8008,
    requestedRoleId: 8008,
    loadedChapterId: 404,
    requestedChapterId: 404,
    conversationScopeByRoleId: {
      8008: { chapterId: 404, lineageId: null, latestHistoryId: 60 },
    },
  });

  useChatStore.getState().appendHumanizedReplyPart(8008, {
    event_id: "part:without-local-lineage",
    role_id: 8008,
    chapter_id: 404,
    lineage_id: "line-boot",
    job_id: 11,
    history_id: 61,
    part_index: 0,
    content: "live reply before summary",
  }, 404);

  assert.equal(useChatStore.getState().messages.some((message) => message.id === "61"), true);
});

test("typing and failure events accept a matching chapter before local lineage hydration", () => {
  useChatStore.setState({
    messages: [{ id: "61", role: "user", content: "pending", deliveryState: "sent", jobId: 12 }],
    pendingReplyJobIds: [12],
    typingJobIds: [],
    conversationScopeByRoleId: {
      8008: { chapterId: 404, lineageId: null, latestHistoryId: 61 },
    },
  });

  useChatStore.getState().markRoleTyping(8008, {
    event_id: "typing:before-lineage",
    role_id: 8008,
    chapter_id: 404,
    lineage_id: "line-boot",
    job_id: 12,
  }, 404);
  assert.deepEqual(useChatStore.getState().typingJobIds, [12]);
  useChatStore.getState().markHumanizedReplyFailed(8008, {
    event_id: "failed:before-lineage",
    role_id: 8008,
    chapter_id: 404,
    lineage_id: "line-boot",
    job_id: 12,
    source_message_ids: [61],
  }, 404);

  assert.deepEqual(useChatStore.getState().typingJobIds, []);
  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, []);
  assert.equal(useChatStore.getState().messages[0].deliveryState, "failed");
});

test("a trusted realtime event adopts lineage only for the current unknown chapter", () => {
  useChatStore.setState({
    conversationScopeByRoleId: {
      8008: { chapterId: 404, lineageId: null, latestHistoryId: 61 },
    },
  });

  assert.equal(typeof useChatStore.getState().adoptRealtimeConversationLineage, "function");
  assert.equal(useChatStore.getState().adoptRealtimeConversationLineage(8008, 404, "line-boot"), true);
  assert.deepEqual(useChatStore.getState().conversationScopeByRoleId[8008], {
    chapterId: 404,
    lineageId: "line-boot",
    latestHistoryId: 61,
  });
  assert.equal(useChatStore.getState().adoptRealtimeConversationLineage(8008, 405, "line-other"), false);
});
