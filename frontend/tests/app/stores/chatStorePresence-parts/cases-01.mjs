import { assert, after, afterEach, beforeEach, test, MemoryStorage, chatApi, setStoredAuthTokens, loadRuntimeConfig, useAuthStore, selectIsRoleTyping, useChatStore, originalSendMessage, originalSendSticker, originalFetchHistory, originalDeleteFailedMessage, scopeSequence, currentScopeSession, resetChatStore } from "../chatStorePresence.support.mjs";

test("send failure keeps the user message as failed without setting a global chat error", async () => {
  chatApi.sendMessage = async () => {
    throw new Error("network down");
  };

  const result = await useChatStore.getState().sendMessage("玩家", 10001, "你在吗？");

  const state = useChatStore.getState();
  assert.equal(state.error, null);
  assert.equal(state.isSending, false);
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].role, "user");
  assert.equal(state.messages[0].content, "你在吗？");
  assert.equal(state.messages[0].deliveryState, "failed");
  assert.deepEqual(result, { ok: false, retainedInChat: true });
});

test("send success returns the persisted user message id", async () => {
  chatApi.sendMessage = async () => ({
    phase: "queued", job_id: 77, role_id: 10001, burst_key: "role:10001:message:501",
    user_message_id: 501, source_message_ids: [501], selected_message_ids: [501], skipped_message_ids: [],
    generation_due_at: 1000, quiet_deferred_until: null, activity: null,
  });

  const result = await useChatStore.getState().sendMessage("玩家", 10001, "收到吗？");

  assert.deepEqual(result, { ok: true, messageId: "501" });
});

test("presence copy does not urge users to interrupt a resting role", async () => {
  chatApi.sendMessage = async () => ({
    phase: "queued", job_id: 77, role_id: 10001, burst_key: "role:10001:message:501",
    user_message_id: 501, source_message_ids: [501], selected_message_ids: [501], skipped_message_ids: [],
    generation_due_at: 1000, quiet_deferred_until: Math.floor(Date.now() / 1000) + 3600,
    activity: { reason: "quiet_hours_deferred", label: "休息" },
  });

  await useChatStore.getState().sendMessage("玩家", 10001, "晚安");

  assert.doesNotMatch(useChatStore.getState().rolePresence.label, /除非你很着急/);
});

test("humanized failure marks the matching user message failed by job id without global error copy", async () => {
  chatApi.sendMessage = async () => ({
    phase: "queued",
    job_id: 77,
    role_id: 10001,
    burst_key: "role:10001:message:501",
    user_message_id: 501,
    source_message_ids: [501],
    selected_message_ids: [501],
    skipped_message_ids: [],
    generation_due_at: 1000,
    quiet_deferred_until: null,
    activity: null,
  });

  await useChatStore.getState().sendMessage("玩家", 10001, "刚才那句你看到了吗？");
  useChatStore.getState().markRoleTyping(10001, {
    event_id: "humanized_typing:77",
    job_id: 77,
    role_id: 10001,
  });
  useChatStore.getState().markHumanizedReplyFailed(10001, {
    event_id: "humanized_failed:77",
    job_id: 77,
    role_id: 10001,
  });

  const state = useChatStore.getState();
  assert.equal(state.error, null);
  assert.equal(state.isAwaitingHumanizedReply, false);
  assert.deepEqual(state.pendingReplyJobIds, []);
  assert.deepEqual(state.typingJobIds, []);
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].id, "501");
  assert.equal(state.messages[0].jobId, 77);
  assert.equal(state.messages[0].deliveryState, "failed");
});

test("humanized failure can mark a history-loaded user message by source message id", () => {
  useChatStore.setState({
    messages: [
      {
        id: "501",
        role: "user",
        content: "刷新前发送的消息。",
        timestamp: 1000,
        deliveryState: "sent",
      },
    ],
  });

  useChatStore.getState().markHumanizedReplyFailed(10001, {
    event_id: "humanized_failed:77:source",
    job_id: 77,
    role_id: 10001,
    source_message_ids: [501],
  });

  const [message] = useChatStore.getState().messages;
  assert.equal(message.jobId, 77);
  assert.equal(message.deliveryState, "failed");
});

test("loadHistory restores failed delivery metadata for manual retry", async () => {
  chatApi.fetchHistory = async () => ([
    {
      id: 501,
      role: "user",
      message: "离线期间失败的消息。",
      timestamp: 1000,
      job_id: 77,
      delivery_state: "failed",
    },
  ]);

  await useChatStore.getState().loadHistory(10001);

  const [message] = useChatStore.getState().messages;
  assert.equal(message.id, "501");
  assert.equal(message.timestamp, 1000);
  assert.equal(message.jobId, 77);
  assert.equal(message.deliveryState, "failed");
});

test("loadHistory keeps event pool metadata on event-driven proactive messages", async () => {
  chatApi.fetchHistory = async () => ([
    {
      id: 901,
      role: "assistant",
      message: "刚刚有片银杏叶落在我的书页上，突然想告诉你。",
      timestamp: 1000,
      source: "proactive_contact",
      proactive_event_id: 41,
      chapter_id: 7,
      metadata: {
        proactive_feedback: {
          less_like_this: true,
          suppress_source: true,
          reduce_today: true,
          pause: true,
        },
        event_pool: {
          event_id: "pool-leaf-1",
          status: "consumed",
          event_type: "small_happening",
          title: "银杏叶落在书页上",
          summary: "角色把刚发生的小事分享给用户。",
        },
      },
    },
  ]);

  await useChatStore.getState().loadHistory(10001);

  const [message] = useChatStore.getState().messages;
  assert.equal(message.id, "901");
  assert.equal(message.source, "proactive_contact");
  assert.equal(message.proactiveEventId, 41);
  assert.equal(message.chapterId, 7);
  assert.equal(message.metadata?.proactive_feedback?.suppress_source, true);
  assert.equal(message.metadata?.event_pool?.status, "consumed");
  assert.equal(message.metadata?.event_pool?.title, "银杏叶落在书页上");
});

test("reconcileHistory upgrades an existing sent message to failed", async () => {
  useChatStore.setState({
    messages: [
      {
        id: "501",
        role: "user",
        content: "等待失败状态回补。",
        timestamp: 1000,
        deliveryState: "sent",
      },
    ],
  });
  chatApi.fetchHistory = async () => ([
    {
      id: 501,
      role: "user",
      message: "等待失败状态回补。",
      timestamp: 1000,
      job_id: 77,
      delivery_state: "failed",
    },
  ]);

  await useChatStore.getState().reconcileHistory(10001);

  const [message] = useChatStore.getState().messages;
  assert.equal(message.jobId, 77);
  assert.equal(message.deliveryState, "failed");
});

test("reconcileHistory clears a failed overlay after the durable history becomes sent", async () => {
  useChatStore.setState({
    messages: [
      { id: "501", role: "user", content: "已被继续处理。", timestamp: 1000, deliveryState: "failed", jobId: 77 },
    ],
  });
  chatApi.fetchHistory = async () => ([
    { id: 501, role: "user", message: "已被继续处理。", timestamp: 1000 },
  ]);

  await useChatStore.getState().reconcileHistory(10001);

  const [message] = useChatStore.getState().messages;
  assert.equal(message.deliveryState, "sent");
  assert.equal(message.jobId, 77);
});

test("reconcileHistory refreshes proactive feedback capabilities after source suppression", async () => {
  useChatStore.setState({
    messages: [
      {
        id: "901",
        role: "assistant",
        content: "还记得那件事吗？",
        timestamp: 1000,
        deliveryState: "sent",
        source: "proactive_contact",
        metadata: {
          proactive_feedback: {
            less_like_this: true,
            suppress_source: true,
            reduce_today: true,
            pause: true,
          },
          event_pool: { event_id: "pool-1", status: "consumed" },
        },
      },
    ],
  });
  chatApi.fetchHistory = async () => ([
    {
      id: 901,
      role: "assistant",
      message: "还记得那件事吗？",
      timestamp: 1000,
      source: "proactive_contact",
      metadata: {
        proactive_feedback: {
          less_like_this: true,
          suppress_source: false,
          reduce_today: true,
          pause: true,
        },
      },
    },
  ]);

  await useChatStore.getState().reconcileHistory(10001);

  const [message] = useChatStore.getState().messages;
  assert.equal(message.metadata?.proactive_feedback?.suppress_source, false);
  assert.equal(message.metadata?.event_pool?.event_id, "pool-1");
});

test("clearMessages fences an in-flight history reconcile from the old timeline", async () => {
  let resolveHistory;
  chatApi.fetchHistory = () => new Promise((resolve) => {
    resolveHistory = resolve;
  });
  useChatStore.setState({
    messages: [{ id: "501", role: "user", content: "旧时间线。", deliveryState: "sent" }],
    loadedRoleId: 10001,
    requestedRoleId: 10001,
  });

  const pending = useChatStore.getState().reconcileHistory(10001);
  useChatStore.getState().clearMessages();
  resolveHistory([{ id: 502, role: "assistant", message: "迟到的旧分支回复。", timestamp: 1002 }]);
  await pending;

  assert.deepEqual(useChatStore.getState().messages, []);
});

test("retryMessage resends the existing failed user message without inserting a duplicate", async () => {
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
  const calls = [];
  chatApi.sendMessage = async (...args) => {
    calls.push(args);
    return ({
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
  };

  await useChatStore.getState().retryMessage(10001, "501", "玩家");

  const state = useChatStore.getState();
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].id, "501");
  assert.equal(state.messages[0].content, "再发一次。");
  assert.equal(state.messages[0].jobId, 88);
  assert.equal(state.messages[0].deliveryState, "sent");
  assert.equal(state.error, null);
  assert.deepEqual(calls[0][5], { messageId: 501, jobId: 77 });
});

