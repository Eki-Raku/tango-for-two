import { assert, after, afterEach, beforeEach, test, MemoryStorage, chatApi, setStoredAuthTokens, loadRuntimeConfig, useAuthStore, selectIsRoleTyping, useChatStore, originalSendMessage, originalSendSticker, originalFetchHistory, originalDeleteFailedMessage, scopeSequence, currentScopeSession, resetChatStore } from "../chatStorePresence.support.mjs";

test("reconcileHistory keeps the single persisted user row reused by retry", async () => {
  useChatStore.setState({
    messages: [
      {
        id: "501",
        role: "user",
        content: "再发一次。",
        timestamp: 1000,
        deliveryState: "failed",
        jobId: 77,
      },
    ],
  });
  chatApi.sendMessage = async () => ({
    phase: "queued",
    job_id: 88,
    role_id: 10001,
    burst_key: "role:10001:message:501:retry:1",
    user_message_id: 501,
    source_message_ids: [501],
    selected_message_ids: [501],
    skipped_message_ids: [],
    generation_due_at: 1000,
    quiet_deferred_until: null,
    activity: null,
  });
  chatApi.fetchHistory = async () => [
    { id: 501, role: "user", message: "再发一次。", timestamp: 1000 },
  ];

  await useChatStore.getState().retryMessage(10001, "501", "玩家");
  await useChatStore.getState().reconcileHistory(10001);

  const userMessages = useChatStore.getState().messages.filter((message) => message.role === "user");
  assert.equal(userMessages.length, 1);
  assert.equal(userMessages[0].id, "501");
});

test("retry success fences an older failed reconcile response", async () => {
  let resolveHistory;
  chatApi.fetchHistory = () => new Promise((resolve) => {
    resolveHistory = resolve;
  });
  useChatStore.setState({
    messages: [
      { id: "501", role: "user", content: "再发一次。", timestamp: 1000, deliveryState: "failed", jobId: 77 },
    ],
    loadedRoleId: 10001,
    requestedRoleId: 10001,
  });
  chatApi.sendMessage = async () => ({
    phase: "queued",
    job_id: 88,
    role_id: 10001,
    burst_key: "role:10001:message:501:retry:1",
    user_message_id: 501,
    source_message_ids: [501],
    selected_message_ids: [501],
    skipped_message_ids: [],
    generation_due_at: 1002,
    quiet_deferred_until: null,
    activity: null,
  });

  const staleReconcile = useChatStore.getState().reconcileHistory(10001);
  await useChatStore.getState().retryMessage(10001, "501", "玩家");
  resolveHistory([
    { id: 501, role: "user", message: "再发一次。", timestamp: 1000, delivery_state: "failed", job_id: 77 },
  ]);
  await staleReconcile;

  const [message] = useChatStore.getState().messages;
  assert.equal(message.deliveryState, "sent");
  assert.equal(message.jobId, 88);
});

test("retryMessage rebinds every failed user message from the same burst", async () => {
  useChatStore.setState({
    messages: [
      { id: "501", role: "user", content: "第一条。", timestamp: 1000, deliveryState: "failed", jobId: 77 },
      { id: "502", role: "user", content: "第二条。", timestamp: 1001, deliveryState: "failed", jobId: 77 },
    ],
  });
  chatApi.sendMessage = async () => ({
    phase: "queued",
    job_id: 88,
    role_id: 10001,
    burst_key: "role:10001:message:501:retry:1",
    user_message_id: 501,
    source_message_ids: [501, 502],
    selected_message_ids: [501, 502],
    skipped_message_ids: [],
    generation_due_at: 1002,
    quiet_deferred_until: null,
    activity: null,
  });

  await useChatStore.getState().retryMessage(10001, "501", "玩家");

  const messages = useChatStore.getState().messages;
  assert.deepEqual(messages.map((message) => message.id), ["501", "502"]);
  assert.deepEqual(messages.map((message) => message.jobId), [88, 88]);
  assert.deepEqual(messages.map((message) => message.deliveryState), ["sent", "sent"]);
});

test("deleteFailedMessage removes failed user messages and hides persisted rows from reconcile", async () => {
  const deleted = [];
  useChatStore.setState({
    messages: [
      {
        id: "501",
        role: "user",
        content: "删掉这条失败消息。",
        timestamp: 1000,
        deliveryState: "failed",
        jobId: 77,
      },
    ],
  });
  chatApi.deleteFailedMessage = async (roleId, messageId) => {
    deleted.push({ roleId, messageId });
    return { deleted: true, message_id: messageId };
  };
  chatApi.fetchHistory = async () => [
    {
      id: 501,
      role: "user",
      message: "删掉这条失败消息。",
      timestamp: 1000,
      delivery_state: "failed",
      job_id: 77,
    },
  ];

  await useChatStore.getState().deleteFailedMessage(10001, "501");
  await useChatStore.getState().reconcileHistory(10001);

  assert.deepEqual(deleted, [{ roleId: 10001, messageId: 501 }]);
  assert.equal(useChatStore.getState().messages.length, 0);
});

test("typing presence turns on with typing events and resets on part or failure", () => {
  useChatStore.getState().markRoleTyping(10001, {
    event_id: "humanized_typing:91",
    job_id: 91,
    role_id: 10001,
  });

  assert.equal(selectIsRoleTyping(useChatStore.getState()), true);

  useChatStore.getState().appendHumanizedReplyPart(10001, {
    event_id: "humanized:91:0:701",
    job_id: 91,
    role_id: 10001,
    history_id: 701,
    part_index: 0,
    part_count: 1,
    content: "看见了。",
    timestamp: 123450,
  });

  assert.equal(selectIsRoleTyping(useChatStore.getState()), false);
  assert.equal(useChatStore.getState().messages[0].timestamp, 123450);
  assert.equal(useChatStore.getState().messages[0].jobId, 91);

  useChatStore.getState().markRoleTyping(10001, {
    event_id: "humanized_typing:92",
    job_id: 92,
    role_id: 10001,
  });
  useChatStore.getState().markHumanizedReplyFailed(10001, {
    event_id: "humanized_failed:92",
    job_id: 92,
    role_id: 10001,
  });

  assert.equal(selectIsRoleTyping(useChatStore.getState()), false);
});

test("humanized part with proactive_contact source stays marked as proactive contact", () => {
  useChatStore.getState().appendHumanizedReplyPart(10001, {
    event_id: "proactive:12:901",
    job_id: 12,
    role_id: 10001,
    history_id: 901,
    part_index: 0,
    part_count: 1,
    content: "刚刚突然想到你，今天过得还好吗？",
    source: "proactive_contact",
  });

  const state = useChatStore.getState();
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].id, "901");
  assert.equal(state.messages[0].role, "assistant");
  assert.equal(state.messages[0].source, "proactive_contact");
  assert.equal(state.rolePresence.kind, "available");
  assert.match(state.rolePresence.label, /主动/);
});

test("event-driven proactive humanized parts keep event pool metadata", () => {
  useChatStore.getState().appendHumanizedReplyPart(10001, {
    event_id: "proactive:41:903",
    job_id: 41,
    role_id: 10001,
    history_id: 903,
    part_index: 0,
    part_count: 1,
    content: "刚刚有片银杏叶落在我的书页上。",
    source: "proactive_contact",
    proactive_event_id: 41,
    chapter_id: 7,
    metadata: {
      proactive_feedback: {
        less_like_this: true,
        suppress_source: false,
        reduce_today: true,
        pause: true,
      },
      event_pool: {
        event_id: "pool-leaf-1",
        status: "consumed",
        event_type: "small_happening",
        title: "银杏叶落在书页上",
      },
    },
  });

  const [message] = useChatStore.getState().messages;
  assert.equal(message.source, "proactive_contact");
  assert.equal(message.proactiveEventId, 41);
  assert.equal(message.chapterId, 7);
  assert.equal(message.metadata?.proactive_feedback?.suppress_source, false);
  assert.equal(message.metadata?.event_pool?.event_id, "pool-leaf-1");
  assert.equal(message.metadata?.event_pool?.title, "银杏叶落在书页上");
});

test("proactive_contact humanized parts do not clear an unrelated awaited reply", () => {
  useChatStore.setState({
    isAwaitingHumanizedReply: true,
    pendingReplyJobIds: [77],
    typingJobIds: [77],
  });

  useChatStore.getState().appendHumanizedReplyPart(10001, {
    event_id: "proactive:12:902",
    job_id: 12,
    role_id: 10001,
    history_id: 902,
    part_index: 0,
    part_count: 1,
    content: "我先给你发一条，不打断你刚才那句。",
    source: "proactive_contact",
  });

  const state = useChatStore.getState();
  assert.equal(state.isAwaitingHumanizedReply, true);
  assert.deepEqual(state.pendingReplyJobIds, [77]);
  assert.deepEqual(state.typingJobIds, [77]);
  assert.equal(state.messages[0].source, "proactive_contact");
});

test("queued ack exposes delayed or sleeping role presence for the chat page", async () => {
  const now = Date.now() / 1000;
  chatApi.sendMessage = async () => ({
    phase: "queued",
    job_id: 101,
    role_id: 10001,
    burst_key: "role:10001:message:801",
    user_message_id: 801,
    source_message_ids: [801],
    selected_message_ids: [801],
    skipped_message_ids: [],
    generation_due_at: now + 3600,
    quiet_deferred_until: now + 3600,
    activity: {
      label: "睡觉",
      reason: "quiet_hours_deferred",
      until_ts: now + 3600,
    },
  });

  await useChatStore.getState().sendMessage("玩家", 10001, "醒着吗？");

  const presence = useChatStore.getState().rolePresence;
  assert.equal(presence.kind, "sleeping");
  assert.match(presence.label, /休息|睡觉/);
  assert.equal(presence.until, now + 3600);
});

test("optional status API payload updates delayed and sleeping role presence", () => {
  const now = Date.now() / 1000;

  useChatStore.getState().applyRolePresenceStatus({
    status: "busy",
    activity: "上课",
    next_available_at: now + 1800,
  });

  let presence = useChatStore.getState().rolePresence;
  assert.equal(presence.kind, "delayed");
  assert.match(presence.label, /上课/);
  assert.equal(presence.until, now + 1800);

  useChatStore.getState().applyRolePresenceStatus({
    current: {
      interruptibility: "blocked",
      activity: "睡觉",
      end_ts: now + 3600,
    },
  });

  presence = useChatStore.getState().rolePresence;
  assert.equal(presence.kind, "sleeping");
  assert.match(presence.label, /休息|睡觉/);
  assert.equal(presence.until, now + 3600);
});


test("explicitly unaccepted send repeats its operation and keeps one durable row", async () => {
  chatApi.sendMessage = async () => { throw Object.assign(new Error("busy"), { name: "ApiError", userMessage: "busy", errorCode: "CHAT-3009", httpStatus: 409 }); };
  await useChatStore.getState().sendMessage("玩家", 10001, "稍后再发");
  const rejected = useChatStore.getState().messages[0];
  assert.equal(rejected.enqueueRejected, true);
  chatApi.sendMessage = async (...args) => {
    assert.equal(args[5], undefined);
    assert.equal(args[6].clientOperationId, rejected.clientOperationId);
    return { phase: "queued", job_id: 88, role_id: 10001, user_message_id: 501,
      source_message_ids: [501], selected_message_ids: [501], skipped_message_ids: [],
      generation_due_at: 1000, quiet_deferred_until: null, activity: null };
  };
  await useChatStore.getState().retryMessage(10001, rejected.id, "玩家");
  const messages = useChatStore.getState().messages;
  assert.equal(messages.length, 1);
  assert.equal(messages[0].id, "501");
  assert.equal(messages[0].jobId, 88);
  assert.equal(messages[0].deliveryState, "sent");
  assert.equal(messages[0].enqueueRejected, false);
});

test("lost send receipts can be confirmed with the same operation while a completed reply stays terminal", async () => {
  useChatStore.setState({ messages: [{ id: "pending-user", role: "user", content: "不重复", deliveryState: "failed", clientOperationId: "original", enqueueRejected: true }] });
  const operations = [];
  chatApi.sendMessage = async (...args) => {
    operations.push(args[6].clientOperationId);
    if (operations.length === 1) throw new Error("connection lost after send");
    return { phase: "queued", job_id: 88, role_id: 10001, user_message_id: 501,
      source_message_ids: [501], generation_due_at: 1000, reply_pending: false };
  };
  await useChatStore.getState().retryMessage(10001, "pending-user", "玩家");
  assert.equal(useChatStore.getState().messages[0].enqueueRejected, false);
  await useChatStore.getState().retryMessage(10001, "pending-user", "玩家");
  assert.deepEqual(operations, ["original", "original"]);
  const { messages, pendingReplyJobIds } = useChatStore.getState();
  assert.deepEqual(messages.map(message => [message.id, message.deliveryState]), [["501", "sent"]]);
  assert.deepEqual(pendingReplyJobIds, []);
});

test("cancelled receipt confirmation retries with its original operation", async () => {
  const { chatStoreRuntime } = await import("../../../../app/stores/chat/chatStoreRuntime.ts");
  useChatStore.setState({ messages: [{ id: "pending-user", role: "user", content: "取消后不复制", deliveryState: "failed", clientOperationId: "original", enqueueRejected: true }] });
  let calls = 0;
  chatApi.sendMessage = async (...args) => {
    assert.equal(args[6].clientOperationId, "original");
    calls += 1;
    if (calls === 1) chatStoreRuntime.deduplicator.cancelAll();
    return { phase: "queued", job_id: 88, role_id: 10001, user_message_id: 501,
      source_message_ids: [501], selected_message_ids: [501], skipped_message_ids: [],
      generation_due_at: 1000, quiet_deferred_until: null, activity: null };
  };
  await useChatStore.getState().retryMessage(10001, "pending-user", "玩家");
  assert.equal(useChatStore.getState().messages[0].enqueueRejected, false);
  await useChatStore.getState().retryMessage(10001, "pending-user", "玩家");
  assert.equal(calls, 2);
  assert.deepEqual(useChatStore.getState().messages.map(message => message.id), ["501"]);
});
