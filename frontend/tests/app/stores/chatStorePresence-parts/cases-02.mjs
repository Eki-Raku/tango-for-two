import { assert, after, afterEach, beforeEach, test, MemoryStorage, chatApi, setStoredAuthTokens, loadRuntimeConfig, useAuthStore, selectIsRoleTyping, useChatStore, originalSendMessage, originalSendSticker, originalFetchHistory, originalDeleteFailedMessage, scopeSequence, currentScopeSession, resetChatStore } from "../chatStorePresence.support.mjs";

test("optional status API active_block blocked payload updates blocked role presence", () => {
  useChatStore.getState().applyRolePresenceStatus({
    role_id: 10001,
    eligible: false,
    skip_reason: "schedule_not_free",
    active_block: {
      interruptibility: "blocked",
      activity: "上课",
      note: "考试周不方便看消息",
      start: "10:00",
      end: "12:00",
    },
  });

  const presence = useChatStore.getState().rolePresence;
  assert.equal(presence.kind, "blocked");
  assert.match(presence.label, /上课/);
  assert.equal(presence.detail, "考试周不方便看消息");
});

test("text send ack only releases sending after the user leaves its conversation view", async () => {
  let resolveSend;
  chatApi.sendMessage = () => new Promise((resolve) => {
    resolveSend = resolve;
  });
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-old", latestHistoryId: 50 } },
  });

  const pending = useChatStore.getState().sendMessage("玩家", 10001, "旧时间线消息", 3);
  useChatStore.setState({
    messages: [{ id: "900", role: "assistant", content: "new view", deliveryState: "sent" }],
    loadedRoleId: 10002,
    requestedRoleId: 10002,
    loadedChapterId: 4,
    requestedChapterId: 4,
    isAwaitingHumanizedReply: false,
    pendingReplyJobIds: [],
    rolePresence: { kind: "available", label: "new view presence", source: "fallback", updatedAt: 0 },
  });
  resolveSend({
    phase: "queued", job_id: 77, role_id: 10001, burst_key: "old-view",
    user_message_id: 501, source_message_ids: [501], selected_message_ids: [501], skipped_message_ids: [],
    generation_due_at: 1000, quiet_deferred_until: null, activity: null,
  });
  await pending;

  const state = useChatStore.getState();
  assert.equal(state.isSending, false);
  assert.deepEqual(state.messages.map((message) => message.id), ["900"]);
  assert.deepEqual(state.pendingReplyJobIds, []);
  assert.equal(state.isAwaitingHumanizedReply, false);
  assert.equal(state.rolePresence.label, "new view presence");
});

test("same-view fresh history does not make a later text ack stale", async () => {
  let resolveSend;
  chatApi.sendMessage = () => new Promise((resolve) => {
    resolveSend = resolve;
  });
  chatApi.fetchHistory = async () => [];
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 } },
  });

  const pendingSend = useChatStore.getState().sendMessage("玩家", 10001, "same view", 3);
  await useChatStore.getState().loadHistory(10001, undefined, 3);
  resolveSend({
    phase: "queued", job_id: 77, role_id: 10001, burst_key: "same-view",
    user_message_id: 501, source_message_ids: [501], selected_message_ids: [501], skipped_message_ids: [],
    generation_due_at: 1000, quiet_deferred_until: null, activity: null,
  });
  await pendingSend;

  const state = useChatStore.getState();
  assert.equal(state.messages.some((message) => message.id === "501" && message.deliveryState === "sent"), true);
  assert.deepEqual(state.pendingReplyJobIds, [77]);
  assert.equal(state.isAwaitingHumanizedReply, true);
});

test("fresh history racing a first-message ack converges to one durable user row", async () => {
  let resolveSend;
  let resolveHistory;
  chatApi.sendMessage = () => new Promise((resolve) => {
    resolveSend = resolve;
  });
  chatApi.fetchHistory = () => new Promise((resolve) => {
    resolveHistory = resolve;
  });
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: null,
    requestedChapterId: null,
    conversationScopeByRoleId: {},
    messages: [],
  });

  const pendingSend = useChatStore.getState().sendMessage("玩家", 10001, "first message");
  const pendingHistory = useChatStore.getState().loadHistory(10001);
  resolveHistory([{
    id: 501,
    role: "user",
    message: "first message",
    timestamp: 1000,
    chapter_id: 2,
  }]);
  await pendingHistory;
  resolveSend({
    phase: "queued", job_id: 77, role_id: 10001, chapter_id: 2, burst_key: "first-message",
    user_message_id: 501, source_message_ids: [501], selected_message_ids: [501], skipped_message_ids: [],
    generation_due_at: 1000, quiet_deferred_until: null, activity: null,
  });
  await pendingSend;

  const state = useChatStore.getState();
  assert.equal(state.messages.filter((message) => message.id === "501").length, 1);
  assert.equal(state.messages[0]?.jobId, 77);
  assert.equal(state.messages[0]?.chapterId, 2);
  assert.deepEqual(state.pendingReplyJobIds, [77]);
});

test("same-view queued ack restores an optimistic row removed by initial history", async () => {
  let resolveSend;
  chatApi.sendMessage = () => new Promise((resolve) => {
    resolveSend = resolve;
  });

  const pending = useChatStore.getState().sendMessage("玩家", 10001, "冷加载也不能吞掉我");
  await Promise.resolve();
  useChatStore.setState({ messages: [] });
  resolveSend({
    phase: "queued",
    job_id: 79,
    role_id: 10001,
    burst_key: "role:10001:message:503",
    user_message_id: 503,
    source_message_ids: [503],
    selected_message_ids: [503],
    skipped_message_ids: [],
    generation_due_at: 1000,
    quiet_deferred_until: null,
    activity: null,
  });
  await pending;

  const state = useChatStore.getState();
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].id, "503");
  assert.equal(state.messages[0].content, "冷加载也不能吞掉我");
  assert.equal(state.messages[0].deliveryState, "sent");
  assert.equal(state.messages[0].jobId, 79);
});

test("re-applying the same account session scope cannot orphan an in-flight local send", async () => {
  let resolveSend;
  chatApi.sendMessage = () => new Promise((resolve) => {
    resolveSend = resolve;
  });
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: null,
    requestedChapterId: null,
    conversationScopeByRoleId: {},
    messages: [],
  });

  const pendingSend = useChatStore.getState().sendMessage("玩家", 10001, "scope hydration");
  useChatStore.getState().setRealtimeEventScope(
    "https://backend.example",
    "account-hydrated",
    currentScopeSession,
  );
  resolveSend({
    phase: "queued", job_id: 77, role_id: 10001, chapter_id: 2, burst_key: "scope-hydration",
    user_message_id: 501, source_message_ids: [501], selected_message_ids: [501], skipped_message_ids: [],
    generation_due_at: 1000, quiet_deferred_until: null, activity: null,
  });
  await pendingSend;

  const state = useChatStore.getState();
  assert.equal(state.messages.some((message) => message.id === "501" && message.jobId === 77), true);
  assert.deepEqual(state.pendingReplyJobIds, [77]);
  assert.equal(state.isAwaitingHumanizedReply, true);
});

test("sticker send ack only releases sending after the chapter changes", async () => {
  let resolveSend;
  chatApi.sendSticker = () => new Promise((resolve) => {
    resolveSend = resolve;
  });
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-old", latestHistoryId: 50 } },
  });
  const sticker = { id: 12, asset_url: "/uploads/sticker.webp", label: "wave", mime_type: "image/webp" };

  const pending = useChatStore.getState().sendSticker("玩家", 10001, sticker, 3);
  useChatStore.setState({
    messages: [{ id: "901", role: "assistant", content: "new chapter", deliveryState: "sent" }],
    loadedChapterId: 4,
    requestedChapterId: 4,
    isAwaitingHumanizedReply: false,
    pendingReplyJobIds: [],
    rolePresence: { kind: "available", label: "new chapter presence", source: "fallback", updatedAt: 0 },
  });
  resolveSend({
    phase: "queued", job_id: 78, role_id: 10001, burst_key: "old-sticker-view",
    user_message_id: 502, source_message_ids: [502], selected_message_ids: [502], skipped_message_ids: [],
    generation_due_at: 1000, quiet_deferred_until: null, activity: null,
    sticker_metadata: { sticker_id: 12, asset_url: "/uploads/sticker.webp", label: "wave", mime_type: "image/webp" },
  });
  await pending;

  const state = useChatStore.getState();
  assert.equal(state.isSending, false);
  assert.deepEqual(state.messages.map((message) => message.id), ["901"]);
  assert.deepEqual(state.pendingReplyJobIds, []);
  assert.equal(state.isAwaitingHumanizedReply, false);
  assert.equal(state.rolePresence.label, "new chapter presence");
});

test("retry ack only releases sending after the chapter changes", async () => {
  let resolveSend;
  chatApi.sendMessage = () => new Promise((resolve) => {
    resolveSend = resolve;
  });
  useChatStore.setState({
    messages: [{ id: "501", role: "user", content: "retry old", deliveryState: "failed", jobId: 77, chapterId: 3 }],
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-old", latestHistoryId: 501 } },
  });

  const pending = useChatStore.getState().retryMessage(10001, "501", "玩家", 3);
  useChatStore.setState({
    messages: [{ id: "902", role: "assistant", content: "new chapter", deliveryState: "sent" }],
    loadedChapterId: 4,
    requestedChapterId: 4,
    isAwaitingHumanizedReply: false,
    pendingReplyJobIds: [],
    rolePresence: { kind: "available", label: "new retry presence", source: "fallback", updatedAt: 0 },
  });
  resolveSend({
    phase: "queued", job_id: 88, role_id: 10001, burst_key: "old-retry-view",
    user_message_id: 501, source_message_ids: [501], selected_message_ids: [501], skipped_message_ids: [],
    generation_due_at: 1000, quiet_deferred_until: null, activity: null,
  });
  await pending;

  const state = useChatStore.getState();
  assert.equal(state.isSending, false);
  assert.deepEqual(state.messages.map((message) => message.id), ["902"]);
  assert.deepEqual(state.pendingReplyJobIds, []);
  assert.equal(state.isAwaitingHumanizedReply, false);
  assert.equal(state.rolePresence.label, "new retry presence");
});

test("proactive SSE messages append as assistant messages and dedupe by history id", () => {
  useChatStore.getState().appendProactiveMessage(10001, {
    event_id: "proactive:9001",
    event_type: "proactive_message",
    role_id: 10001,
    history_id: 9001,
    proactive_event_id: 91,
    chapter_id: 7,
    message: "刚刚路过一家甜品店，突然想起你。",
    timestamp: 123456,
    metadata: {
      proactive_feedback: {
        less_like_this: false,
        suppress_source: false,
        reduce_today: true,
        pause: true,
      },
    },
  });
  useChatStore.getState().appendProactiveMessage(10001, {
    event_id: "proactive:9001",
    event_type: "proactive_message",
    role_id: 10001,
    history_id: 9001,
    message: "刚刚路过一家甜品店，突然想起你。",
    timestamp: 123456,
  });
  useChatStore.getState().appendProactiveMessage(10001, {
    event_id: "proactive:other-role",
    event_type: "proactive_message",
    role_id: 10002,
    history_id: 9002,
    message: "这条不属于当前角色。",
    timestamp: 123457,
  });

  const state = useChatStore.getState();
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].id, "9001");
  assert.equal(state.messages[0].role, "assistant");
  assert.equal(state.messages[0].source, "proactive_contact");
  assert.equal(state.messages[0].proactiveEventId, 91);
  assert.equal(state.messages[0].chapterId, 7);
  assert.equal(state.messages[0].metadata?.proactive_feedback?.reduce_today, true);
  assert.equal(state.messages[0].content, "刚刚路过一家甜品店，突然想起你。");
  assert.equal(state.messages[0].timestamp, 123456);
  assert.equal(state.rolePresence.kind, "available");
  assert.match(state.rolePresence.label, /主动/);
});
