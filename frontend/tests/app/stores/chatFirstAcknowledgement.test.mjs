import { assert, test, chatApi, useChatStore } from './chatStorePresence.support.mjs';
const ack = { phase: 'queued', role_id: 10001, chapter_id: 901, user_message_id: 501,
  job_id: 77, source_message_ids: [501], selected_message_ids: [501], skipped_message_ids: [],
  generation_due_at: 1000, quiet_deferred_until: null, activity: null };

test('first sent message establishes durable scope before the first reply event', async () => {
  useChatStore.setState({ loadedRoleId: 10001, requestedRoleId: 10001,
    loadedChapterId: null, requestedChapterId: null, conversationScopeByRoleId: {} });
  chatApi.sendMessage = async () => ack;
  await useChatStore.getState().sendMessage('玩家', 10001, '你好');
  assert.deepEqual(useChatStore.getState().getConversationScope(10001), {
    chapterId: 901, lineageId: null, latestHistoryId: 501,
  });
  useChatStore.getState().adoptRealtimeConversationLineage(10001, 901, 'first-world', 502);
  useChatStore.getState().markRoleTyping(10001, { role_id: 10001, chapter_id: 901,
    lineage_id: 'first-world', job_id: 77 }, 901);
  assert.deepEqual(useChatStore.getState().typingJobIds, [77]);
  useChatStore.getState().appendHumanizedReplyPart(10001, {
    role_id: 10001, chapter_id: 901, lineage_id: 'first-world', job_id: 77,
    history_id: 502, content: '你好。', part_index: 0, part_count: 1, timestamp: 1001,
  }, 901);
  assert.equal(useChatStore.getState().messages.at(-1).content, '你好。');
  assert.equal(useChatStore.getState().isAwaitingHumanizedReply, false);
});

test('late first-message acknowledgement cannot select a world in another role view', async () => {
  useChatStore.setState({ loadedRoleId: 10001, requestedRoleId: 10001,
    loadedChapterId: null, requestedChapterId: null, conversationScopeByRoleId: {} });
  let finish;
  chatApi.sendMessage = () => new Promise(resolve => { finish = resolve; });
  const pending = useChatStore.getState().sendMessage('玩家', 10001, '你好');
  useChatStore.setState({ loadedRoleId: 10002, requestedRoleId: 10002, messages: [],
    loadedChapterId: 902, requestedChapterId: 902 });
  finish(ack);
  await pending;
  assert.equal(useChatStore.getState().getConversationScope(10001), undefined);
  assert.equal(useChatStore.getState().loadedChapterId, 902);
  assert.deepEqual(useChatStore.getState().messages, []);
});

test('history committed before send acknowledgement does not flash a duplicate user bubble', async () => {
  useChatStore.setState({ loadedRoleId: 10001, requestedRoleId: 10001,
    loadedChapterId: 901, requestedChapterId: 901,
    conversationScopeByRoleId: {10001: {chapterId: 901, lineageId: null, latestHistoryId: 0}} });
  let finish;
  chatApi.sendMessage = () => new Promise(resolve => { finish = resolve; });
  const pending = useChatStore.getState().sendMessage('玩家', 10001, '你好', 901);
  chatApi.fetchHistory = async () => [{id:501, role:'user', message:'你好', chapter_id:901, timestamp:1000}];
  await useChatStore.getState().loadHistory(10001, undefined, 901);
  assert.equal(useChatStore.getState().messages.length, 1);
  assert.equal(useChatStore.getState().messages[0].isOptimistic, true);
  const renderKey = useChatStore.getState().messages[0].renderKey;
  finish(ack);
  await pending;
  assert.equal(useChatStore.getState().messages[0].renderKey, renderKey);
  assert.equal(useChatStore.getState().messages.length, 1);
  assert.equal(useChatStore.getState().messages[0].id, '501');
});
