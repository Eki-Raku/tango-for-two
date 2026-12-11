import { assert, test, chatApi, useChatStore } from "../chatStorePresence.support.mjs";
import { resolveRequestChapterId } from "../../../../app/stores/chat/realtimeScopes.ts";
import { resolveStopTargetJobId } from "../../../../app/stores/chat/chatStoreSendActions.ts";
import { chatStoreRuntime } from "../../../../app/stores/chat/chatStoreRuntime.ts";

test("U1-F: resetConversationScope invalidates in-flight unread summary and preserves target chapter", async () => {
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: {
      10001: { chapterId: 3, lineageId: "line-old", latestHistoryId: 50 },
    },
    unreadByRoleId: { 10001: 2 },
  });

  // 1. 旧世界 chapter 3 发起未读摘要，捕获 token
  const token = useChatStore.getState().beginUnreadSummaryHydration();

  // 2. 分支/激活成功：原子重置到新世界 chapter 9
  useChatStore.getState().resetConversationScope(10001, 9, "line-branch");
  assert.equal(useChatStore.getState().conversationScopeByRoleId[10001].chapterId, 9);
  assert.equal(useChatStore.getState().conversationScopeByRoleId[10001].lineageId, "line-branch");

  // 3. 旧摘要带原 token 迟到返回 chapter 3
  useChatStore.getState().hydrateUnreadSummary([
    {
      role_id: 10001,
      chapter_id: 3,
      lineage_id: "line-old",
      latest_visible_history_id: 45,
      unread_count: 5,
    },
  ], token);

  // 验证：目标 chapter 9 绝不被覆盖回 3
  const stateAfterLateSummary = useChatStore.getState();
  assert.equal(stateAfterLateSummary.conversationScopeByRoleId[10001].chapterId, 9);
  assert.equal(stateAfterLateSummary.conversationScopeByRoleId[10001].lineageId, "line-branch");

  // 4. 返回联络：作用域解析必须指向目标 chapter 9
  const resolvedChapterId = resolveRequestChapterId(stateAfterLateSummary, 10001);
  assert.equal(resolvedChapterId, 9);

  // 5. 切换后新发起的有效摘要可以正常更新
  const freshToken = useChatStore.getState().beginUnreadSummaryHydration();
  useChatStore.getState().hydrateUnreadSummary([
    {
      role_id: 10001,
      chapter_id: 9,
      lineage_id: "line-branch",
      latest_visible_history_id: 60,
      unread_count: 0,
    },
  ], freshToken);

  const stateAfterFreshSummary = useChatStore.getState();
  assert.equal(stateAfterFreshSummary.conversationScopeByRoleId[10001].chapterId, 9);
  assert.equal(stateAfterFreshSummary.unreadByRoleId[10001], 0);
});

test("U1-F: reverse direction world activation also prevents stale summary overwrite", () => {
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 9,
    requestedChapterId: 9,
    conversationScopeByRoleId: {
      10001: { chapterId: 9, lineageId: "line-branch", latestHistoryId: 60 },
    },
    unreadByRoleId: { 10001: 1 },
  });

  const token = useChatStore.getState().beginUnreadSummaryHydration();

  // 激活回原世界 chapter 3
  useChatStore.getState().resetConversationScope(10001, 3, "line-original");

  // 迟到的 chapter 9 摘要到达
  useChatStore.getState().hydrateUnreadSummary([
    {
      role_id: 10001,
      chapter_id: 9,
      lineage_id: "line-branch",
      latest_visible_history_id: 65,
      unread_count: 3,
    },
  ], token);

  const state = useChatStore.getState();
  assert.equal(state.conversationScopeByRoleId[10001].chapterId, 3);
  assert.equal(state.conversationScopeByRoleId[10001].lineageId, "line-original");
  assert.equal(resolveRequestChapterId(state, 10001), 3);
});

test("U4-F Direction A: stopped reply is not resurrected by a late fetchActiveReply response", async () => {
  let resolveActiveReply;
  chatApi.fetchActiveReply = () => resolveActiveReply
    ? Promise.resolve({ phase: "idle", job_id: null })
    : new Promise(resolve => { resolveActiveReply = resolve; });

  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: {
      10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 },
    },
    pendingReplyJobIds: [91],
    typingJobIds: [91],
    isAwaitingHumanizedReply: true,
  });

  // 1. 发起活动表达查询（在途挂起）
  const pendingHydrate = useChatStore.getState().hydrateActiveReply(10001, 3);

  // 2. 在途中用户停止回复
  chatApi.stopReply = async () => ({
    phase: "stopped",
    job_id: 91,
    role_id: 10001,
    chapter_id: 3,
    stopped_parts: 1,
    cancelled: true,
  });
  await useChatStore.getState().stopReply(10001, 3, 91);

  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, []);
  assert.equal(useChatStore.getState().isAwaitingHumanizedReply, false);

  // 3. 迟到的活动表达响应返回 delivering
  resolveActiveReply({
    phase: "delivering",
    job_id: 91,
    role_id: 10001,
    chapter_id: 3,
    lineage_id: "line-live",
    input_revision: 1,
    part_count: 3,
    published_parts: 1,
    source_message_ids: [50],
  });
  await pendingHydrate;

  // 验证：已停止的任务 91 绝不复活
  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, []);
  assert.equal(useChatStore.getState().isAwaitingHumanizedReply, false);
});

test("U4-F Direction B: history reconcile with part 0 preserves pending stop entry in both arrival orders", async () => {
  // 顺序 1：活动查询先返回，包含首段的历史补拉后返回
  chatApi.fetchActiveReply = async () => ({
    phase: "delivering",
    job_id: 35,
    role_id: 10001,
    chapter_id: 3,
    lineage_id: "line-live",
    input_revision: 1,
    part_count: 5,
    published_parts: 1,
    source_message_ids: [55],
  });
  chatApi.fetchHistory = async () => [
    {
      id: 701,
      role: "assistant",
      message: "第一段内容",
      timestamp: 1001,
      chapter_id: 3,
      humanized_reply_job_id: 35,
    },
  ];

  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: {
      10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 },
    },
    messages: [
      { id: "55", role: "user", content: "讲个故事", deliveryState: "sent", jobId: 35, chapterId: 3 },
    ],
    pendingReplyJobIds: [],
    typingJobIds: [],
    isAwaitingHumanizedReply: false,
  });

  // 活动表达查询先返回：恢复 job 35 等待态
  await useChatStore.getState().hydrateActiveReply(10001, 3);
  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, [35]);
  assert.equal(useChatStore.getState().isAwaitingHumanizedReply, true);

  // 历史补拉后返回：包含首段 assistant 消息
  await useChatStore.getState().reconcileHistory(10001, 3);
  // 关键断言：job 35 仍处于 delivering，停止入口绝不被首段气泡清掉！
  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, [35]);
  assert.equal(useChatStore.getState().isAwaitingHumanizedReply, true);
  // 首段已出，typing 态正常清除
  assert.deepEqual(useChatStore.getState().typingJobIds, []);

  // 顺序 2：历史补拉先返回，活动查询后返回
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: {
      10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 },
    },
    messages: [
      { id: "55", role: "user", content: "讲个故事", deliveryState: "sent", jobId: 35, chapterId: 3 },
    ],
    pendingReplyJobIds: [],
    typingJobIds: [],
    isAwaitingHumanizedReply: false,
  });

  await useChatStore.getState().reconcileHistory(10001, 3);
  await useChatStore.getState().hydrateActiveReply(10001, 3);
  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, [35]);
  assert.equal(useChatStore.getState().isAwaitingHumanizedReply, true);
});

test("U4-F Concurrency: new job confirmed in flight is preserved when old idle returns", async () => {
  let resolveActiveReply;
  chatApi.fetchActiveReply = () => new Promise((resolve) => {
    resolveActiveReply = resolve;
  });

  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: {
      10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 },
    },
    pendingReplyJobIds: [88],
    typingJobIds: [88],
    isAwaitingHumanizedReply: true,
  });

  // 1. 发起针对旧基线 job 88 的恢复查询
  const pendingHydrate = useChatStore.getState().hydrateActiveReply(10001, 3);

  // 2. 请求在飞期间，新任务 job 99 入队确认
  useChatStore.setState((state) => ({
    pendingReplyJobIds: [...state.pendingReplyJobIds, 99],
    typingJobIds: [...state.typingJobIds, 99],
    isAwaitingHumanizedReply: true,
  }));

  // 3. 旧请求返回 idle（服务端判定旧任务 88 已结束）
  resolveActiveReply({
    phase: "idle",
    job_id: null,
    role_id: 10001,
    chapter_id: 3,
  });
  await pendingHydrate;

  // 验证：基线旧任务 88 被收敛清理，但在飞新确认的 job 99 完整保留
  const state = useChatStore.getState();
  assert.deepEqual(state.pendingReplyJobIds, [99]);
  assert.deepEqual(state.typingJobIds, [99]);
  assert.equal(state.isAwaitingHumanizedReply, true);
});

test("U4-G: in-flight active(A) does not usurp stop target or alter priority after B confirmed via sendMessage", async () => {
  let resolveActiveReply;
  chatApi.fetchActiveReply = () => new Promise((resolve) => {
    resolveActiveReply = resolve;
  });

  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: {
      10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 },
    },
    messages: [
      { id: "50", role: "user", content: "第一问", deliveryState: "sent", jobId: 88, chapterId: 3 },
    ],
    pendingReplyJobIds: [88],
    typingJobIds: [88],
    isAwaitingHumanizedReply: true,
  });

  assert.equal(resolveStopTargetJobId(useChatStore.getState()), 88);

  // 1. 发起活动表达查询（在途挂起，服务端当时快照 A=88 delivering）
  const pendingHydrate = useChatStore.getState().hydrateActiveReply(10001, 3);

  // 2. 请求在飞期间，正常路径 sendMessage 确认新任务 B=99
  chatApi.sendMessage = async () => ({
    job_id: 99,
    user_message_id: 51,
    phase: "queued",
    chapter_id: 3,
  });
  await useChatStore.getState().sendMessage("测试角色", 10001, "第二问", 3);

  // 确认 B 之后，当前停止目标必须是 B=99
  assert.equal(resolveStopTargetJobId(useChatStore.getState()), 99);
  assert.deepEqual(useChatStore.getState().pendingReplyJobIds, [88, 99]);

  // 3. 旧活动表达响应 A=88 迟到返回 delivering
  resolveActiveReply({
    phase: "delivering",
    job_id: 88,
    role_id: 10001,
    chapter_id: 3,
    lineage_id: "line-live",
    input_revision: 1,
    part_count: 3,
    published_parts: 1,
    source_message_ids: [50],
  });
  await pendingHydrate;

  // 关键断言：旧 A=88 绝不得被重新排到 B=99 之后，最终停止目标仍必须是 B=99！
  const stateAfterLateAck = useChatStore.getState();
  assert.equal(resolveStopTargetJobId(stateAfterLateAck), 99);
  assert.deepEqual(stateAfterLateAck.pendingReplyJobIds, [88, 99]);
  assert.equal(stateAfterLateAck.isAwaitingHumanizedReply, true);

  // 4. 再次发起针对当前状态的 hydrate，能正常收敛到服务端当前身份 99（清理旧 88）
  chatApi.fetchActiveReply = async () => ({
    phase: "delivering",
    job_id: 99,
    role_id: 10001,
    chapter_id: 3,
    lineage_id: "line-live",
    input_revision: 2,
    part_count: 2,
    published_parts: 0,
    source_message_ids: [51],
  });
  await useChatStore.getState().hydrateActiveReply(10001, 3);

  const stateAfterConverge = useChatStore.getState();
  assert.deepEqual(stateAfterConverge.pendingReplyJobIds, [99]);
  assert.equal(resolveStopTargetJobId(stateAfterConverge), 99);
  assert.equal(stateAfterConverge.isAwaitingHumanizedReply, true);
});

test("U4-G: in-flight active(A) does not usurp stop target after B confirmed via realtime typing and part", async () => {
  let resolveActiveReply;
  chatApi.fetchActiveReply = () => new Promise((resolve) => {
    resolveActiveReply = resolve;
  });

  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: {
      10001: { chapterId: 3, lineageId: "line-live", latestHistoryId: 50 },
    },
    messages: [
      { id: "50", role: "user", content: "第一问", deliveryState: "sent", jobId: 88, chapterId: 3 },
    ],
    pendingReplyJobIds: [88],
    typingJobIds: [88],
    isAwaitingHumanizedReply: true,
  });

  // 1. 发起针对旧快照 A=88 的查询
  const pendingHydrate = useChatStore.getState().hydrateActiveReply(10001, 3);

  // 2. 在飞期间通过发送确认新任务 B=99，并接收实时 typing 与首段 part
  chatApi.sendMessage = async () => ({
    job_id: 99,
    user_message_id: 51,
    phase: "queued",
    chapter_id: 3,
  });
  await useChatStore.getState().sendMessage("测试角色", 10001, "第二问", 3);
  assert.equal(resolveStopTargetJobId(useChatStore.getState()), 99);

  // 2. 实时 SSE 输入与分段确认 B=99
  useChatStore.getState().markRoleTyping(10001, {
    role_id: 10001,
    job_id: 99,
    chapter_id: 3,
    lineage_id: "line-live",
  });
  assert.equal(resolveStopTargetJobId(useChatStore.getState()), 99);

  useChatStore.getState().appendHumanizedReplyPart(10001, {
    role_id: 10001,
    job_id: 99,
    chapter_id: 3,
    lineage_id: "line-live",
    part_index: 0,
    part_count: 2,
    content: "第二问第一段",
    timestamp: 2000,
  });
  assert.equal(resolveStopTargetJobId(useChatStore.getState()), 99);

  // 3. 旧 A=88 迟到返回
  resolveActiveReply({
    phase: "delivering",
    job_id: 88,
    role_id: 10001,
    chapter_id: 3,
    lineage_id: "line-live",
  });
  await pendingHydrate;

  // 验证：停止目标仍为 B=99，A=88 不得重新排到末尾
  const state = useChatStore.getState();
  assert.equal(resolveStopTargetJobId(state), 99);
  assert.deepEqual(state.pendingReplyJobIds, [88, 99]);
});

test("U4-H: stale old-world send ACK does not contaminate latestConfirmedJobByRole or reject new-world hydrate B", async () => {
  let resolveSendAck;
  chatApi.sendMessage = () => new Promise((resolve) => {
    resolveSendAck = resolve;
  });
  let resolveActiveReply;
  chatApi.fetchActiveReply = () => new Promise((resolve) => {
    resolveActiveReply = resolve;
  });

  // 1. 旧世界 chapter 3 中就绪，发起 sendMessage(A) 处于在飞挂起状态
  useChatStore.setState({
    loadedRoleId: 10001,
    requestedRoleId: 10001,
    loadedChapterId: 3,
    requestedChapterId: 3,
    conversationScopeByRoleId: {
      10001: { chapterId: 3, lineageId: "line-old", latestHistoryId: 50 },
    },
    messages: [],
    pendingReplyJobIds: [],
    typingJobIds: [],
    isAwaitingHumanizedReply: false,
  });

  const pendingSend = useChatStore.getState().sendMessage("测试角色", 10001, "旧世界消息", 3);

  // 2. 存档分支/激活成功：resetConversationScope 切换到新世界 chapter 9 并清理旧确认 job
  useChatStore.getState().resetConversationScope(10001, 9, "line-branch");
  assert.equal(useChatStore.getState().conversationScopeByRoleId[10001].chapterId, 9);
  assert.equal(chatStoreRuntime.latestConfirmedJobByRole.get(10001), undefined);

  // 3. 新世界 chapter 9 发起 hydrateActiveReply
  const pendingHydrate = useChatStore.getState().hydrateActiveReply(10001, 9);

  // 4. 旧世界 send ACK A=88 迟到返回
  resolveSendAck({
    job_id: 88,
    user_message_id: 501,
    phase: "queued",
    chapter_id: 3,
  });
  await pendingSend;

  // 验证：因视图已过期，旧 ACK 被页面门禁拒绝，且 latestConfirmedJobByRole 绝不被污染为 88！
  assert.equal(chatStoreRuntime.latestConfirmedJobByRole.get(10001), undefined);

  // 5. 新世界 active-reply 返回合法当前 job B=99
  resolveActiveReply({
    phase: "delivering",
    job_id: 99,
    role_id: 10001,
    chapter_id: 9,
    lineage_id: "line-branch",
    input_revision: 1,
    part_count: 2,
    published_parts: 0,
    source_message_ids: [601],
  });
  await pendingHydrate;

  // 关键断言：合法 B=99 必须成功恢复，绝不被旧 A 误判定为过时，最终 stop target 必须是 B=99！
  const state = useChatStore.getState();
  assert.deepEqual(state.pendingReplyJobIds, [99]);
  assert.equal(state.isAwaitingHumanizedReply, true);
  assert.equal(resolveStopTargetJobId(state), 99);
});

test("U4-H Contrast: clearRealtimeScope purges latestConfirmedJobByRole", () => {
  chatStoreRuntime.latestConfirmedJobByRole.set(10001, 99);
  chatStoreRuntime.latestConfirmedJobByRole.set(10002, 108);
  assert.equal(chatStoreRuntime.latestConfirmedJobByRole.get(10001), 99);
  assert.equal(chatStoreRuntime.latestConfirmedJobByRole.get(10002), 108);

  useChatStore.getState().clearRealtimeScope();

  assert.equal(chatStoreRuntime.latestConfirmedJobByRole.size, 0);
  assert.equal(chatStoreRuntime.latestConfirmedJobByRole.get(10001), undefined);
});



test("role switch never borrows the prior role's loaded chapter while new history is pending", () => {
  const state = {
    ...useChatStore.getState(),
    requestedRoleId: 10002,
    requestedChapterId: null,
    loadedRoleId: 10001,
    loadedChapterId: 2,
    conversationScopeByRoleId: {},
  };
  assert.equal(resolveRequestChapterId(state, 10002), undefined);
  state.conversationScopeByRoleId[10002] = { chapterId: 3, lineageId: 'new-role' };
  assert.equal(resolveRequestChapterId(state, 10002), 3);
  assert.equal(resolveRequestChapterId(state, 10001), 2);
});

test("overlapping role history loads keep their own chapter identity", async () => {
  useChatStore.setState({ loadedRoleId: 10001, requestedRoleId: 10001,
    loadedChapterId: 2, requestedChapterId: 2, conversationScopeByRoleId: {}, messages: [] });
  const calls = [];
  chatApi.fetchHistory = (roleId, _before, _filter, chapterId) => new Promise(resolve => {
    calls.push({ roleId, chapterId, resolve });
  });
  const first = useChatStore.getState().loadHistory(10002);
  const second = useChatStore.getState().loadHistory(10002);
  assert.deepEqual(calls.map(call => [call.roleId, call.chapterId]), [[10002, undefined], [10002, undefined]]);
  for (const call of calls) call.resolve([{ id: 22, role: 'assistant', role_id: 10002, chapter_id: 3,
    message: '新角色原消息', timestamp: 1000 }]);
  await Promise.all([first, second]);
  assert.equal(useChatStore.getState().loadedRoleId, 10002);
  assert.equal(useChatStore.getState().messages[0].id, '22');
});

test("stop targets the reply already delivering before a queued follow-up", () => {
  assert.equal(resolveStopTargetJobId({
    pendingReplyJobIds: [41, 42],
    typingJobIds: [],
    messages: [{ role: "assistant", jobId: 41 }, { role: "user", jobId: 42 }],
  }), 41);
});
