import { assert, after, afterEach, beforeEach, test, MemoryStorage, chatApi, setStoredAuthTokens, loadRuntimeConfig, useAuthStore, useChatStore, originalFetchHistory, originalAdvanceReadCursor, realtimeScopeSequence } from "../chatStoreSseCursor.support.mjs";

test("humanized_reply_stopped clears awaiting and typing only inside the live scope", () => {
  useChatStore.setState({
    loadedRoleId: 7,
    requestedRoleId: 7,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 7: { chapterId: 3, lineageId: "line-a", latestHistoryId: 50 } },
    messages: [{ id: "40", role: "assistant", content: "已送达", timestamp: 1000, deliveryState: "sent" }],
    pendingReplyJobIds: [91],
    typingJobIds: [91],
    isAwaitingHumanizedReply: true,
  });

  // 同角色但另一个章节 / 血脉的停止事件：不得清掉当前会话的等待态
  useChatStore.getState().markHumanizedReplyStopped(7, {
    event_id: "humanized_stopped:other-chapter",
    job_id: 91,
    role_id: 7,
    chapter_id: 4,
    lineage_id: "line-b",
    stopped_parts: 1,
    reason: "user_stop",
  }, 3);

  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, [91]);
  assert.deepEqual(useChatStore.getState().typingJobIds, [91]);
  assert.equal(useChatStore.getState().isAwaitingHumanizedReply, true);

  // 当前作用域的停止事件：清掉该 job 的等待与输入态，且不写任何消息行
  useChatStore.getState().markHumanizedReplyStopped(7, {
    event_id: "humanized_stopped:live",
    job_id: 91,
    role_id: 7,
    chapter_id: 3,
    lineage_id: "line-a",
    stopped_parts: 2,
    reason: "user_stop",
  }, 3);

  const stopped = useChatStore.getState();
  assert.deepEqual(stopped.pendingReplyJobIds, []);
  assert.deepEqual(stopped.typingJobIds, []);
  assert.equal(stopped.isAwaitingHumanizedReply, false);
  assert.equal(stopped.messages.length, 1);

  // 同一 event_id 重放不得再清掉新的等待态
  useChatStore.setState({ pendingReplyJobIds: [92], typingJobIds: [92], isAwaitingHumanizedReply: true });
  useChatStore.getState().markHumanizedReplyStopped(7, {
    event_id: "humanized_stopped:live",
    job_id: 92,
    role_id: 7,
    chapter_id: 3,
    lineage_id: "line-a",
  }, 3);

  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, [92]);
  assert.equal(useChatStore.getState().isAwaitingHumanizedReply, true);
});

test("humanized_input_typing keeps rhythm state without impersonating the role", () => {
  useChatStore.setState({
    loadedRoleId: 7,
    requestedRoleId: 7,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 7: { chapterId: 3, lineageId: "line-a", latestHistoryId: 50 } },
    messages: [{ id: "40", role: "assistant", content: "已送达", timestamp: 1000, deliveryState: "sent" }],
  });
  const expiresAt = Math.floor(Date.now() / 1000) + 8;

  useChatStore.getState().applyInputTyping(7, {
    event_id: "humanized_input_typing:1",
    role_id: 7,
    chapter_id: 3,
    lineage_id: "line-a",
    state: "typing",
    expires_at: expiresAt,
  }, 3);

  const typing = useChatStore.getState();
  assert.equal(typing.messages.length, 1);
  // 用户输入信号只作为节奏输入：不冒充角色正在输入，也不改写角色状态。
  assert.notEqual(typing.rolePresence.kind, "typing");
  assert.equal(typing.inputTypingByScope["7:3:line-a"], expiresAt);
  assert.deepEqual(typing.pendingReplyJobIds, []);

  useChatStore.getState().applyInputTyping(7, {
    event_id: "humanized_input_typing:2",
    role_id: 7,
    chapter_id: 3,
    lineage_id: "line-a",
    state: "idle",
  }, 3);

  const idle = useChatStore.getState();
  assert.deepEqual(idle.inputTypingByScope, {});
  assert.equal(idle.rolePresence.kind, "available");
  assert.equal(idle.messages.length, 1);
});

test("humanized_input_typing ignores another chapter, own session and expired signals", () => {
  useChatStore.setState({
    loadedRoleId: 7,
    requestedRoleId: 7,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 7: { chapterId: 3, lineageId: "line-a", latestHistoryId: 50 } },
    messages: [],
  });

  useChatStore.getState().applyInputTyping(7, {
    event_id: "humanized_input_typing:other",
    role_id: 7,
    chapter_id: 4,
    lineage_id: "line-b",
    state: "typing",
    expires_at: Math.floor(Date.now() / 1000) + 8,
  }, 3);

  assert.deepEqual(useChatStore.getState().inputTypingByScope, {});
  assert.equal(useChatStore.getState().rolePresence.kind, "available");

  useChatStore.getState().applyInputTyping(7, {
    event_id: "humanized_input_typing:expired",
    role_id: 7,
    chapter_id: 3,
    lineage_id: "line-a",
    state: "typing",
    expires_at: Math.floor(Date.now() / 1000) - 1,
  }, 3);
  assert.notEqual(useChatStore.getState().rolePresence.kind, "typing");
  assert.equal(
    useChatStore.getState().inputTypingByScope["7:3:line-a"] < Math.floor(Date.now() / 1000),
    true,
  );

  useChatStore.getState().expireInputTyping(7);

  const expired = useChatStore.getState();
  assert.deepEqual(expired.inputTypingByScope, {});
  assert.equal(expired.rolePresence.kind, "available");
  assert.deepEqual(expired.messages, []);
});
test("own device typing signals are ignored while remote ones stay rhythm-only", () => {
  useChatStore.setState({
    loadedRoleId: 7,
    requestedRoleId: 7,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 7: { chapterId: 3, lineageId: "line-a", latestHistoryId: 50 } },
  });
  const expiresAt = Math.floor(Date.now() / 1000) + 8;

  useChatStore.getState().applyInputTyping(7, {
    event_id: "humanized_input_typing:self",
    role_id: 7,
    chapter_id: 3,
    lineage_id: "line-a",
    state: "typing",
    expires_at: expiresAt,
    sender_session_id: `session-${realtimeScopeSequence}`,
  }, 3);

  // 本设备自己的输入提示不回灌，避免把“我在输入”显示成角色状态。
  assert.deepEqual(useChatStore.getState().inputTypingByScope, {});

  useChatStore.getState().applyInputTyping(7, {
    event_id: "humanized_input_typing:remote",
    role_id: 7,
    chapter_id: 3,
    lineage_id: "line-a",
    state: "typing",
    expires_at: expiresAt,
    sender_session_id: "another-device-session",
  }, 3);

  const state = useChatStore.getState();
  assert.equal(state.inputTypingByScope["7:3:line-a"], expiresAt);
  assert.notEqual(state.rolePresence.kind, "typing");

  useChatStore.getState().clearInputTyping(7);
  assert.deepEqual(useChatStore.getState().inputTypingByScope, {});
});

test("humanized_reply_silenced ends waiting without an error or a bubble", () => {
  useChatStore.setState({
    loadedRoleId: 7,
    requestedRoleId: 7,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 7: { chapterId: 3, lineageId: "line-a", latestHistoryId: 50 } },
    messages: [{ id: "40", role: "assistant", content: "已送达", timestamp: 1000, deliveryState: "sent" }],
    pendingReplyJobIds: [93],
    typingJobIds: [93],
    isAwaitingHumanizedReply: true,
  });

  useChatStore.getState().markHumanizedReplySilenced(7, {
    event_id: "humanized_silenced:93",
    job_id: 93,
    role_id: 7,
    chapter_id: 3,
    lineage_id: "line-a",
    reason: "silent_turn",
  }, 3);

  const state = useChatStore.getState();
  assert.deepEqual(state.pendingReplyJobIds, []);
  assert.deepEqual(state.typingJobIds, []);
  assert.equal(state.isAwaitingHumanizedReply, false);
  assert.equal(state.messages.length, 1);
  assert.equal(state.rolePresence.kind, "available");
  assert.match(state.rolePresence.label, /没有说话/);
});

test("remote typing with lost idle expires at TTL without clearing a newer reply", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 2000000 });
  useChatStore.setState({
    loadedRoleId: 7, requestedRoleId: 7, loadedChapterId: 3, requestedChapterId: 3,
    conversationScopeByRoleId: { 7: { chapterId: 3, lineageId: "line-a", latestHistoryId: 50 } },
    inputTypingByScope: {}, pendingReplyJobIds: [99], typingJobIds: [99],
  });
  const payload = { event_id: "remote-disconnected", role_id: 7, chapter_id: 3,
    lineage_id: "line-a", state: "typing", expires_at: 2008,
    sender_session_id: "independent-session-b" };
  useChatStore.getState().applyInputTyping(7, payload, 3);
  t.mock.timers.tick(7999);
  useChatStore.getState().expireInputTyping(7);
  assert.equal(useChatStore.getState().inputTypingByScope["7:3:line-a"], 2008);
  // 没有 idle：只靠到期清理；不能撤销此时正在生成的新回复。
  t.mock.timers.tick(2);
  useChatStore.getState().expireInputTyping(7);
  assert.deepEqual(useChatStore.getState().inputTypingByScope, {});
  assert.deepEqual(useChatStore.getState().typingJobIds, [99]);
  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, [99]);
  useChatStore.getState().applyInputTyping(7, { ...payload, event_id: "foreign-role", role_id: 8, expires_at: 2020 }, 3);
  assert.deepEqual(useChatStore.getState().inputTypingByScope, {});
});


test("read receipts are scoped, survive stop, and recover after a missed typing event", async () => {
  useChatStore.setState({
    loadedRoleId: 7, requestedRoleId: 7, loadedChapterId: 3, requestedChapterId: 3,
    conversationScopeByRoleId: { 7: { chapterId: 3, lineageId: "line-a", latestHistoryId: 52 } },
    messages: [{ id: "50", role: "user", content: "first", chapterId: 3, jobId: 91 },
      { id: "51", role: "user", content: "second", chapterId: 3, jobId: 92 },
      { id: "52", role: "assistant", content: "reply", chapterId: 3 }],
  });
  const event = { job_id: 91, role_id: 7, chapter_id: 3, lineage_id: "line-a", read_receipts: [{ history_id: 50, read_at: 1000 }] };
  useChatStore.getState().markRoleTyping(7, { ...event, chapter_id: 4 }, 3);
  assert.equal(useChatStore.getState().messages[0].roleReadAt, undefined);
  useChatStore.getState().markRoleTyping(7, event, 3);
  assert.equal(useChatStore.getState().messages[0].roleReadAt, 1000);
  assert.equal(useChatStore.getState().messages[1].roleReadAt, undefined);
  useChatStore.getState().markHumanizedReplyStopped(7, event, 3);
  assert.equal(useChatStore.getState().messages[0].roleReadAt, 1000);
  chatApi.fetchHistory = async (...args) => {
    assert.equal(args[4], 50);
    return [{ id: 51, role: "user", message: "second", chapter_id: 3, role_read_at: 1002 }];
  };
  await useChatStore.getState().reconcileHistory(7, 3);
  assert.equal(useChatStore.getState().messages[1].roleReadAt, 1002);
});
