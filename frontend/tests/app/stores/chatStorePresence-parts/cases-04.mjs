import { assert, after, afterEach, beforeEach, test, MemoryStorage, chatApi, setStoredAuthTokens, loadRuntimeConfig, useAuthStore, selectIsRoleTyping, useChatStore, originalSendMessage, originalSendSticker, originalFetchHistory, originalDeleteFailedMessage, originalStopReply, originalSendTyping, scopeSequence, currentScopeSession, resetChatStore } from "../chatStorePresence.support.mjs";

test("explicit stop ack marks the optimistic user row sent without entering awaiting state", async () => {
  chatApi.sendMessage = async () => ({
    phase: "stopped",
    role_id: 10001,
    chapter_id: 3,
    user_message_id: 501,
    job_id: null,
    stopped_parts: 2,
    cancelled: true,
    source_message_ids: [501],
  });
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 } },
    messages: [{ id: "700", role: "assistant", content: "半句话", deliveryState: "sent" }],
    pendingReplyJobIds: [88],
    typingJobIds: [88],
    isAwaitingHumanizedReply: true,
  });

  const result = await useChatStore.getState().sendMessage("玩家", 10001, "先停一下", 3);

  const state = useChatStore.getState();
  assert.deepEqual(result, { ok: true, messageId: "501" });
  const row = state.messages.find((message) => message.id === "501");
  assert.equal(row.deliveryState, "sent");
  assert.equal(row.isOptimistic, false);
  assert.equal(row.jobId, undefined);
  assert.equal(row.content, "先停一下");
  assert.equal(state.isSending, false);
  assert.equal(state.isAwaitingHumanizedReply, false);
  assert.deepEqual(state.pendingReplyJobIds, []);
  assert.deepEqual(state.typingJobIds, []);
  assert.equal(selectIsRoleTyping(state), false);
});

// 每条回复都可能尚未入队、正在等待或正在输入。停止回执只结束它点名的那条。
const replyStates = ["absent", "waiting", "typing"];
for (const first of replyStates) {
  for (const second of replyStates) {
    for (const third of replyStates) {
      const states = [first, second, third];
      const jobIds = [88, 99, 111];
      for (const stopped of jobIds) {
        test(`stopped sticker reply ${stopped} preserves other jobs in ${states.join("/")}`, async () => {
          chatApi.sendSticker = async () => ({
            phase: "stopped", role_id: 10001, chapter_id: 3, user_message_id: 501,
            job_id: stopped, stopped_parts: 1, cancelled: true, source_message_ids: [501],
          });
          const pending = jobIds.filter((_, index) => states[index] !== "absent");
          const typing = jobIds.filter((_, index) => states[index] === "typing");
          useChatStore.setState({
            loadedRoleId: 10001, requestedRoleId: 10001, loadedChapterId: 3, requestedChapterId: 3,
            conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 } },
            pendingReplyJobIds: pending, typingJobIds: typing, isAwaitingHumanizedReply: pending.length > 0,
          });
          const sticker = { id: 17, label: "合成表情", asset_url: "/uploads/fixture.png", mime_type: "image/png" };
          assert.equal(await useChatStore.getState().sendSticker("玩家", 10001, sticker, 3), true);
          const state = useChatStore.getState();
          const remaining = pending.filter(id => id !== stopped);
          assert.deepEqual(state.pendingReplyJobIds, remaining);
          assert.deepEqual(state.typingJobIds, typing.filter(id => id !== stopped));
          assert.equal(state.isAwaitingHumanizedReply, remaining.length > 0);
          assert.equal(state.messages.find(message => message.id === "501").deliveryState, "sent");
        });
      }
    }
  }
}

test("stopReply posts the stop then clears awaiting and typing for the live scope", async () => {
  const stopCalls = [];
  chatApi.stopReply = async (payload) => {
    stopCalls.push(payload);
    return { phase: "stopped", job_id: 88, role_id: 10001, chapter_id: 3, stopped_parts: 2, cancelled: true };
  };
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 } },
    pendingReplyJobIds: [88],
    typingJobIds: [88],
    isAwaitingHumanizedReply: true,
  });

  await useChatStore.getState().stopReply(10001, 3);

  assert.equal(stopCalls.length, 1);
  assert.equal(stopCalls[0].roleId, 10001);
  assert.equal(stopCalls[0].chapterId, 3);
  assert.equal(stopCalls[0].expectedSessionId, currentScopeSession);
  assert.equal(stopCalls[0].signal instanceof AbortSignal, true);
  const state = useChatStore.getState();
  assert.deepEqual(state.pendingReplyJobIds, []);
  assert.deepEqual(state.typingJobIds, []);
  assert.equal(state.isAwaitingHumanizedReply, false);
  assert.equal(state.isSending, false);
});

test("stopReply without an explicit chapter resolves the live conversation scope", async () => {
  const stopCalls = [];
  chatApi.stopReply = async (payload) => {
    stopCalls.push(payload);
    return { phase: "stopped", job_id: 88, role_id: 10001, chapter_id: 3, stopped_parts: 1, cancelled: true };
  };
  useChatStore.setState({
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 } },
    pendingReplyJobIds: [88],
    typingJobIds: [88],
    isAwaitingHumanizedReply: true,
  });

  await useChatStore.getState().stopReply(10001);

  assert.equal(stopCalls.length, 1);
  assert.equal(stopCalls[0].chapterId, 3);
  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, []);
});

test("stopReply stays idempotent while the same stop request is still in flight", async () => {
  const stopCalls = [];
  let resolveStop;
  chatApi.stopReply = (payload) => {
    stopCalls.push(payload);
    return new Promise((resolve) => {
      resolveStop = resolve;
    });
  };
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 } },
    pendingReplyJobIds: [88],
    typingJobIds: [88],
    isAwaitingHumanizedReply: true,
  });

  const first = useChatStore.getState().stopReply(10001, 3);
  const second = useChatStore.getState().stopReply(10001, 3);
  resolveStop({ phase: "stopped", job_id: 88, role_id: 10001, chapter_id: 3, stopped_parts: 2, cancelled: true });
  await Promise.all([first, second]);

  assert.equal(stopCalls.length, 1);
  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, []);
});

test("stopReply cannot clear awaiting state after the account session is replaced", async () => {
  let resolveStop;
  chatApi.stopReply = () => new Promise((resolve) => {
    resolveStop = resolve;
  });
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 } },
    pendingReplyJobIds: [88],
    typingJobIds: [88],
    isAwaitingHumanizedReply: true,
  });

  const pending = useChatStore.getState().stopReply(10001, 3);
  useAuthStore.setState({ user: { user_id: "account-replaced", user_name: "测试账号" } });
  resolveStop({ phase: "stopped", job_id: 88, role_id: 10001, chapter_id: 3, stopped_parts: 2, cancelled: true });
  await pending;

  const state = useChatStore.getState();
  assert.deepEqual(state.pendingReplyJobIds, [88]);
  assert.deepEqual(state.typingJobIds, [88]);
  assert.equal(state.isAwaitingHumanizedReply, true);
});

test("publishTyping posts the input signal with the session fence and swallows failures", async () => {
  const typingCalls = [];
  chatApi.sendTyping = async (payload) => {
    typingCalls.push(payload);
    return { accepted: true };
  };
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 } },
  });

  await useChatStore.getState().publishTyping(10001, 3, "typing");
  assert.deepEqual(typingCalls[0], {
    roleId: 10001,
    chapterId: 3,
    state: "typing",
    expectedSessionId: currentScopeSession,
  });

  chatApi.sendTyping = async () => {
    throw new Error("typing endpoint unavailable");
  };
  await useChatStore.getState().publishTyping(10001, 3, "idle");
  assert.equal(useChatStore.getState().isAwaitingHumanizedReply, false);
});
test("multi-part reply keeps the stop entry until the last part is committed", () => {
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 } },
    pendingReplyJobIds: [301],
    typingJobIds: [301],
    isAwaitingHumanizedReply: true,
  });

  useChatStore.getState().appendHumanizedReplyPart(10001, {
    event_id: "humanized:301:0:801",
    job_id: 301,
    role_id: 10001,
    history_id: 801,
    part_index: 0,
    part_count: 3,
    content: "第一段。",
    timestamp: 123460,
  });

  const afterFirst = useChatStore.getState();
  assert.deepEqual(afterFirst.pendingReplyJobIds, [301]);
  assert.equal(afterFirst.isAwaitingHumanizedReply, true);
  assert.deepEqual(afterFirst.typingJobIds, []);
  assert.equal(selectIsRoleTyping(afterFirst), false);

  useChatStore.getState().appendHumanizedReplyPart(10001, {
    event_id: "humanized:301:2:802",
    job_id: 301,
    role_id: 10001,
    history_id: 802,
    part_index: 2,
    part_count: 3,
    content: "最后一段。",
    timestamp: 123462,
  });

  const afterLast = useChatStore.getState();
  assert.deepEqual(afterLast.pendingReplyJobIds, []);
  assert.equal(afterLast.isAwaitingHumanizedReply, false);
  assert.deepEqual(afterLast.messages.map((message) => message.content), ["第一段。", "最后一段。"]);
});

test("a late stop ack only clears the expression it acknowledged", async () => {
  let resolveStop;
  chatApi.stopReply = () => new Promise((resolve) => {
    resolveStop = resolve;
  });
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 } },
    pendingReplyJobIds: [88],
    typingJobIds: [88],
    isAwaitingHumanizedReply: true,
  });

  const pending = useChatStore.getState().stopReply(10001, 3);
  // 停止请求在飞期间，同一世界又入队了一条新回复。
  useChatStore.setState((state) => ({
    pendingReplyJobIds: [...state.pendingReplyJobIds, 99],
    typingJobIds: [...state.typingJobIds, 99],
    isAwaitingHumanizedReply: true,
  }));
  resolveStop({ phase: "stopped", job_id: 88, role_id: 10001, chapter_id: 3, stopped_parts: 1, cancelled: true });
  await pending;

  const state = useChatStore.getState();
  assert.deepEqual(state.pendingReplyJobIds, [99]);
  assert.deepEqual(state.typingJobIds, [99]);
  assert.equal(state.isAwaitingHumanizedReply, true);
});

test("an idle stop ack clears only what was already waiting when it started", async () => {
  let resolveStop;
  chatApi.stopReply = () => new Promise((resolve) => {
    resolveStop = resolve;
  });
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 } },
    pendingReplyJobIds: [88],
    typingJobIds: [88],
    isAwaitingHumanizedReply: true,
  });

  const pending = useChatStore.getState().stopReply(10001, 3);
  useChatStore.setState((state) => ({
    pendingReplyJobIds: [...state.pendingReplyJobIds, 99],
    typingJobIds: [...state.typingJobIds, 99],
  }));
  resolveStop({ phase: "idle", job_id: null, role_id: 10001, chapter_id: 3, stopped_parts: 0, cancelled: false });
  await pending;

  const state = useChatStore.getState();
  assert.deepEqual(state.pendingReplyJobIds, [99]);
  assert.deepEqual(state.typingJobIds, [99]);
  assert.equal(state.isAwaitingHumanizedReply, true);
});

test("stopReply surfaces a visible failure and keeps the waiting state", async () => {
  chatApi.stopReply = async () => {
    throw new Error("stop endpoint unavailable");
  };
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 } },
    pendingReplyJobIds: [88],
    typingJobIds: [88],
    isAwaitingHumanizedReply: true,
  });

  await useChatStore.getState().stopReply(10001, 3);

  const state = useChatStore.getState();
  assert.deepEqual(state.pendingReplyJobIds, [88]);
  assert.deepEqual(state.typingJobIds, [88]);
  assert.equal(state.isAwaitingHumanizedReply, true);
  assert.equal(state.rolePresence.kind, "delayed");
  assert.match(state.rolePresence.label, /没能停下/);
});
test("a late part event still renders after the waiting state is gone", () => {
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 } },
    messages: [],
    pendingReplyJobIds: [],
    typingJobIds: [],
    isAwaitingHumanizedReply: false,
  });

  useChatStore.getState().appendHumanizedReplyPart(10001, {
    event_id: "humanized:401:0:901",
    job_id: 401,
    role_id: 10001,
    history_id: 901,
    part_index: 0,
    part_count: 2,
    content: "已经说出口的一句。",
    timestamp: 123470,
  });

  const state = useChatStore.getState();
  assert.deepEqual(state.messages.map((message) => message.content), ["已经说出口的一句。"]);
  assert.deepEqual(state.pendingReplyJobIds, []);
});
test("stopReply names the newest waiting expression at click time", async () => {
  const stopCalls = [];
  chatApi.stopReply = async (payload) => {
    stopCalls.push(payload);
    return { phase: "stopped", job_id: payload.jobId, role_id: 10001, chapter_id: 3, stopped_parts: 1, cancelled: true };
  };
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 } },
    pendingReplyJobIds: [88, 99],
    typingJobIds: [99],
    isAwaitingHumanizedReply: true,
  });

  await useChatStore.getState().stopReply(10001, 3);

  // 点击时点名最新等待身份；服务端不会再退而取消别的表达。
  assert.equal(stopCalls.length, 1);
  assert.equal(stopCalls[0].jobId, 99);
  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, [88]);

  await useChatStore.getState().stopReply(10001, 3, 88);
  assert.equal(stopCalls[1].jobId, 88);
  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, []);
});

test("a late stop ack for an older expression keeps the newer waiting state", async () => {
  let resolveStop;
  chatApi.stopReply = () => new Promise((resolve) => {
    resolveStop = resolve;
  });
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 } },
    pendingReplyJobIds: [88],
    typingJobIds: [88],
    isAwaitingHumanizedReply: true,
  });

  const pending = useChatStore.getState().stopReply(10001, 3, 88);
  useChatStore.setState((state) => ({
    pendingReplyJobIds: [...state.pendingReplyJobIds, 99],
    typingJobIds: [...state.typingJobIds, 99],
    isAwaitingHumanizedReply: true,
  }));
  resolveStop({ phase: "stopped", job_id: 88, role_id: 10001, chapter_id: 3, stopped_parts: 1, cancelled: true });
  await pending;

  const state = useChatStore.getState();
  assert.deepEqual(state.pendingReplyJobIds, [99]);
  assert.equal(state.isAwaitingHumanizedReply, true);
});
test("resetConversationScope switches the durable scope to the new world", () => {
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 } },
    messages: [{ id: "700", role: "assistant", content: "旧世界消息", deliveryState: "sent" }],
    pendingReplyJobIds: [88],
    typingJobIds: [88],
    isAwaitingHumanizedReply: true,
  });

  useChatStore.getState().resetConversationScope(10001, 9, "line-branch");

  const state = useChatStore.getState();
  assert.equal(state.conversationScopeByRoleId[10001].chapterId, 9);
  assert.equal(state.conversationScopeByRoleId[10001].lineageId, "line-branch");
  assert.deepEqual(state.messages, []);
  assert.deepEqual(state.pendingReplyJobIds, []);
  assert.equal(state.isAwaitingHumanizedReply, false);
  assert.equal(state.loadedChapterId, null);
  assert.equal(state.requestedChapterId, null);
});

test("hydrateActiveReply restores the live waiting identity but never revives terminal jobs", async () => {
  const calls = [];
  chatApi.fetchActiveReply = async (payload) => {
    calls.push(payload);
    return {
      phase: "running",
      job_id: 91,
      role_id: 10001,
      chapter_id: 3,
      lineage_id: "line-live",
      input_revision: 2,
      part_count: 3,
      published_parts: 1,
      source_message_ids: [50],
    };
  };
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 } },
    pendingReplyJobIds: [],
    typingJobIds: [],
    isAwaitingHumanizedReply: false,
  });

  await useChatStore.getState().hydrateActiveReply(10001, 3);

  const restored = useChatStore.getState();
  assert.deepEqual(restored.pendingReplyJobIds, [91]);
  assert.equal(restored.isAwaitingHumanizedReply, true);
  assert.deepEqual(restored.typingJobIds, [91]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].roleId, 10001);
  assert.equal(calls[0].chapterId, 3);

  useChatStore.getState().markHumanizedReplyStopped(10001, {
    role_id: 10001, chapter_id: 3, lineage_id: "line-live", job_id: 91,
  }, 3);
  useChatStore.getState().markRoleTyping(10001, {
    role_id: 10001, chapter_id: 3, lineage_id: "line-live", job_id: 91,
  }, 3);
  assert.deepEqual(useChatStore.getState().typingJobIds, []);

  // 服务端返回 idle（已取消/失败/完成）时不复活任何等待态。
  useChatStore.getState().resolveStuckAwaiting();
  chatApi.fetchActiveReply = async () => ({
    phase: "idle",
    job_id: null,
    role_id: 10001,
    chapter_id: 3,
    lineage_id: null,
    input_revision: null,
    part_count: 0,
    published_parts: 0,
    source_message_ids: [],
  });
  await useChatStore.getState().hydrateActiveReply(10001, 3);
  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, []);
  assert.equal(useChatStore.getState().isAwaitingHumanizedReply, false);
});

test("hydrateActiveReply ignores another chapter or world identity", async () => {
  chatApi.fetchActiveReply = async () => ({
    phase: "running",
    job_id: 92,
    role_id: 10001,
    chapter_id: 4,
    lineage_id: "line-other",
    input_revision: 1,
    part_count: 0,
    published_parts: 0,
    source_message_ids: [],
  });
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: { 10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 } },
    pendingReplyJobIds: [],
    isAwaitingHumanizedReply: false,
  });

  await useChatStore.getState().hydrateActiveReply(10001, 3);

  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, []);
  assert.equal(useChatStore.getState().isAwaitingHumanizedReply, false);
});
