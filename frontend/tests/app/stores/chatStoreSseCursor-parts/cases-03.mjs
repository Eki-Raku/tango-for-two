import { assert, after, afterEach, beforeEach, test, MemoryStorage, chatApi, setStoredAuthTokens, loadRuntimeConfig, useAuthStore, useChatStore, originalFetchHistory, originalAdvanceReadCursor, realtimeScopeSequence } from "../chatStoreSseCursor.support.mjs";

test("a complete unread summary removes absent roles without changing loaded messages", () => {
  useChatStore.setState({ unreadByRoleId: { 7: 2, 8: 4 } });
  const messages = useChatStore.getState().messages;
  const token = useChatStore.getState().beginUnreadSummaryHydration();
  useChatStore.getState().hydrateUnreadSummary([
    { role_id: 7, chapter_id: 3, lineage_id: "line-a", latest_visible_history_id: 47, unread_count: 2 },
  ], token);
  assert.deepEqual(useChatStore.getState().unreadByRoleId, { 7: 2 });
  assert.equal(useChatStore.getState().messages, messages);
  useChatStore.getState().hydrateUnreadSummary([], useChatStore.getState().beginUnreadSummaryHydration());
  assert.deepEqual(useChatStore.getState().unreadByRoleId, {});
});

test("an unread summary started during read-cursor advancement cannot revive cleared unread", async () => {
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
  const token = useChatStore.getState().beginUnreadSummaryHydration();
  resolveAdvance({ chapter_id: 3, lineage_id: "line-a", latest_visible_history_id: 47 });
  await pending;
  useChatStore.getState().hydrateUnreadSummary([
    {
      role_id: 7,
      chapter_id: 3,
      lineage_id: "line-a",
      latest_visible_history_id: 47,
      unread_count: 4,
    },
  ], token);

  assert.equal(useChatStore.getState().unreadByRoleId[7], 0);
});

test("a cached role switch invalidates an unread summary started for the previous view", async () => {
  chatApi.fetchHistory = async () => [
    { id: 52, role: "assistant", message: "cached target", timestamp: 1002 },
  ];
  await useChatStore.getState().loadHistory(7, undefined, 3);
  useChatStore.setState({
    loadedRoleId: 8,
    requestedRoleId: 8,
    loadedChapterId: 4,
    requestedChapterId: 4,
    unreadByRoleId: { 7: 2 },
    conversationScopeByRoleId: {
      7: { chapterId: 3, lineageId: "line-new", latestHistoryId: 52 },
    },
  });
  const token = useChatStore.getState().beginUnreadSummaryHydration();

  await useChatStore.getState().loadHistory(7, undefined, 3);
  useChatStore.getState().hydrateUnreadSummary([
    {
      role_id: 7,
      chapter_id: 2,
      lineage_id: "line-old",
      latest_visible_history_id: 40,
      unread_count: 1,
    },
  ], token);

  assert.equal(useChatStore.getState().unreadByRoleId[7], 2);
  assert.deepEqual(useChatStore.getState().conversationScopeByRoleId[7], {
    chapterId: 3,
    lineageId: "line-new",
    latestHistoryId: 52,
  });
});

test("typing and failure events accept legacy string role and job ids", () => {
  useChatStore.setState({
    messages: [
      { id: "41", role: "user", content: "offline request", deliveryState: "sent" },
    ],
    pendingReplyJobIds: [9],
    requestedRoleId: 7,
    loadedRoleId: 7,
  });

  useChatStore.getState().markRoleTyping(7, { role_id: "7", job_id: "9" });
  assert.deepEqual(useChatStore.getState().typingJobIds, [9]);

  useChatStore.getState().markHumanizedReplyFailed(7, {
    role_id: "7",
    job_id: "9",
    source_message_ids: [41],
  });

  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, []);
  assert.equal(useChatStore.getState().messages[0].deliveryState, "failed");
});

test("event deduplication is isolated when backend or account scope changes", () => {
  const append = (eventId, historyId) => useChatStore.getState().appendHumanizedReplyPart(7, {
    event_id: eventId,
    role_id: 7,
    job_id: 9,
    history_id: historyId,
    part_index: 0,
    content: `reply-${eventId}`,
  });

  useChatStore.getState().setRealtimeEventScope("https://backend-a", "account-a", "session-a");
  append("legacy:1", 101);
  useChatStore.getState().setRealtimeEventScope("https://backend-b", "account-b", "session-b");
  append("legacy:1", 102);

  assert.deepEqual(
    useChatStore.getState().messages.filter((message) => message.role === "assistant").map((message) => message.id),
    ["102"],
  );
});

test("a background current-chat event can append once and still create one unread marker", () => {
  useChatStore.getState().setRealtimeEventScope("https://backend-a", "account-a", "session-a");
  useChatStore.setState({
    unreadByRoleId: { 7: 0 },
    conversationScopeByRoleId: {
      7: { chapterId: 3, lineageId: "line-a", latestHistoryId: 47 },
    },
  });
  const payload = {
    _sse_event_id: "background:52",
    role_id: 7,
    chapter_id: 3,
    lineage_id: "line-a",
    job_id: 9,
    history_id: 52,
    part_index: 0,
    content: "background reply",
  };

  useChatStore.getState().appendHumanizedReplyPart(7, payload, 3);
  useChatStore.getState().markRealtimeUnread(7, payload._sse_event_id, 3, "line-a", 52);
  useChatStore.getState().markRealtimeUnread(7, payload._sse_event_id, 3, "line-a", 52);

  assert.equal(useChatStore.getState().messages.filter((message) => message.id === "52").length, 1);
  assert.equal(useChatStore.getState().unreadByRoleId[7], 1);
});

test("fresh history preserves an SSE reply that arrived while the request was in flight", async () => {
  let resolveHistory;
  chatApi.fetchHistory = () => new Promise((resolve) => {
    resolveHistory = resolve;
  });
  useChatStore.setState({
    messages: [{ id: "41", role: "assistant", content: "existing", deliveryState: "sent" }],
    loadedRoleId: 7007,
    requestedRoleId: 7007,
    loadedChapterId: 303,
    requestedChapterId: 303,
    conversationScopeByRoleId: {
      7007: { chapterId: 303, lineageId: "line-fresh", latestHistoryId: 41 },
    },
  });

  const pending = useChatStore.getState().loadHistory(7007, undefined, 303);
  useChatStore.getState().appendHumanizedReplyPart(7007, {
    event_id: "fresh-inflight:52",
    role_id: 7007,
    chapter_id: 303,
    lineage_id: "line-fresh",
    job_id: 9,
    history_id: 52,
    part_index: 0,
    content: "arrived during fresh",
  }, 303);
  resolveHistory([
    { id: 41, role: "assistant", message: "existing", timestamp: 1000, chapter_id: 303 },
  ]);
  await pending;

  assert.deepEqual(useChatStore.getState().messages.map((message) => message.id), ["41", "52"]);
});

test("fresh history preserves a newer durable SSE tail already visible at request start", async () => {
  let resolveHistory;
  chatApi.fetchHistory = () => new Promise((resolve) => {
    resolveHistory = resolve;
  });
  useChatStore.setState({
    messages: [
      { id: "41", role: "assistant", content: "history head", deliveryState: "sent", chapterId: 303 },
      { id: "52", role: "assistant", content: "visible durable tail", deliveryState: "sent", chapterId: 303, source: "humanized_reply" },
    ],
    loadedRoleId: 7007,
    requestedRoleId: 7007,
    loadedChapterId: 303,
    requestedChapterId: 303,
    conversationScopeByRoleId: {
      7007: { chapterId: 303, lineageId: "line-fresh", latestHistoryId: 52 },
    },
  });

  const pending = useChatStore.getState().loadHistory(7007, undefined, 303);
  resolveHistory([
    { id: 41, role: "assistant", message: "history head", timestamp: 1000, chapter_id: 303 },
  ]);
  await pending;

  assert.deepEqual(useChatStore.getState().messages.map((message) => message.id), ["41", "52"]);
});

test("fresh history still removes older cached rows omitted by its authoritative window", async () => {
  chatApi.fetchHistory = async () => [
    { id: 41, role: "assistant", message: "authoritative head", timestamp: 1000, chapter_id: 303 },
  ];
  useChatStore.setState({
    messages: [
      { id: "40", role: "assistant", content: "omitted cached row", deliveryState: "sent", chapterId: 303, source: "history" },
      { id: "41", role: "assistant", content: "authoritative head", deliveryState: "sent", chapterId: 303, source: "history" },
    ],
    loadedRoleId: 7007,
    requestedRoleId: 7007,
    loadedChapterId: 303,
    requestedChapterId: 303,
    conversationScopeByRoleId: {
      7007: { chapterId: 303, lineageId: "line-fresh", latestHistoryId: 41 },
    },
  });

  await useChatStore.getState().loadHistory(7007, undefined, 303);

  assert.deepEqual(useChatStore.getState().messages.map((message) => message.id), ["41"]);
});

test("loadMore cannot prepend an old role or chapter after the view changes", async () => {
  let resolveHistory;
  chatApi.fetchHistory = () => new Promise((resolve) => {
    resolveHistory = resolve;
  });
  useChatStore.setState({
    messages: [{ id: "50", role: "assistant", content: "current page", deliveryState: "sent" }],
    hasMore: true,
    loadedRoleId: 7007,
    requestedRoleId: 7007,
    loadedChapterId: 303,
    requestedChapterId: 303,
  });

  const pending = useChatStore.getState().loadMore(7007, 303);
  useChatStore.setState({
    messages: [{ id: "900", role: "assistant", content: "new view", deliveryState: "sent" }],
    loadedRoleId: 8008,
    requestedRoleId: 8008,
    loadedChapterId: 404,
    requestedChapterId: 404,
    isLoadingMore: false,
  });
  resolveHistory([{ id: 40, role: "assistant", message: "old page", timestamp: 900, chapter_id: 303 }]);
  await pending;

  assert.deepEqual(useChatStore.getState().messages.map((message) => message.id), ["900"]);
});

test("loadMore follows the live conversation scope before the page state catches up", async () => {
  let resolveHistory;
  chatApi.fetchHistory = () => new Promise((resolve) => {
    resolveHistory = resolve;
  });
  useChatStore.setState({
    messages: [{ id: "50", role: "assistant", content: "current page", deliveryState: "sent" }],
    hasMore: true,
    loadedRoleId: 7007,
    requestedRoleId: 7007,
    loadedChapterId: 303,
    requestedChapterId: 303,
    conversationScopeByRoleId: {
      7007: { chapterId: 303, lineageId: "line-old", latestHistoryId: 50 },
    },
  });

  const pending = useChatStore.getState().loadMore(7007, 303);
  useChatStore.setState({
    conversationScopeByRoleId: {
      7007: { chapterId: 404, lineageId: "line-new", latestHistoryId: 900 },
    },
  });
  resolveHistory([{ id: 40, role: "assistant", message: "old page", timestamp: 900, chapter_id: 303 }]);
  await pending;

  assert.deepEqual(useChatStore.getState().messages.map((message) => message.id), ["50"]);
});

test("reconcileHistory cannot merge an old scope after live scope switches first", async () => {
  let resolveHistory;
  chatApi.fetchHistory = () => new Promise((resolve) => {
    resolveHistory = resolve;
  });
  useChatStore.setState({
    messages: [{ id: "50", role: "assistant", content: "current page", deliveryState: "sent" }],
    loadedRoleId: 7007,
    requestedRoleId: 7007,
    loadedChapterId: 303,
    requestedChapterId: 303,
    conversationScopeByRoleId: {
      7007: { chapterId: 303, lineageId: "line-old", latestHistoryId: 50 },
    },
  });

  const pending = useChatStore.getState().reconcileHistory(7007, 303);
  useChatStore.setState({
    conversationScopeByRoleId: {
      7007: { chapterId: 404, lineageId: "line-new", latestHistoryId: 900 },
    },
  });
  resolveHistory([{ id: 52, role: "assistant", message: "old scope reply", timestamp: 1001, chapter_id: 303 }]);
  await pending;

  assert.deepEqual(useChatStore.getState().messages.map((message) => message.id), ["50"]);
});

test("typing and failure require the exact live lineage when routed with a chapter", () => {
  useChatStore.setState({
    messages: [{ id: "41", role: "user", content: "pending", deliveryState: "sent", jobId: 9 }],
    pendingReplyJobIds: [9],
    typingJobIds: [],
    conversationScopeByRoleId: {
      7007: { chapterId: 303, lineageId: "line-live", latestHistoryId: 41 },
    },
  });

  useChatStore.getState().markRoleTyping(7007, {
    event_id: "typing:wrong-lineage",
    role_id: 7007,
    chapter_id: 303,
    lineage_id: "line-stale",
    job_id: 9,
  }, 303);
  useChatStore.getState().markHumanizedReplyFailed(7007, {
    event_id: "failed:wrong-lineage",
    role_id: 7007,
    chapter_id: 303,
    lineage_id: "line-stale",
    job_id: 9,
    source_message_ids: [41],
  }, 303);

  assert.deepEqual(useChatStore.getState().typingJobIds, []);
  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, [9]);
  assert.equal(useChatStore.getState().messages[0].deliveryState, "sent");
});
