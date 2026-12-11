import { assert, test, chatApi, useChatStore } from './chatStorePresence.support.mjs';

test('action survives optimistic send, acknowledgement, retry and streamed reply', async () => {
  const ack = { phase: 'queued', role_id: 10001, chapter_id: 901, user_message_id: 501,
    job_id: 77, source_message_ids: [501], selected_message_ids: [501], skipped_message_ids: [],
    generation_due_at: 1000, message_type: 'action', interaction_mode: 'scene' };
  useChatStore.setState({ loadedRoleId: 10001, requestedRoleId: 10001, loadedChapterId: 901, requestedChapterId: 901,
    conversationScopeByRoleId: { 10001: { chapterId: 901, lineageId: 'scene-line', latestHistoryId: 0 } } });
  let finish;
  const requests = [];
  chatApi.sendMessage = (...args) => { requests.push(args); return new Promise(resolve => { finish = resolve; }); };
  const pending = useChatStore.getState().sendMessage('玩家', 10001, '推开门', 901, undefined, 'action');
  assert.equal(useChatStore.getState().messages[0].messageType, 'action');
  finish(ack); await pending;
  assert.equal(requests[0][8], 'action');
  assert.equal(useChatStore.getState().messages[0].interactionMode, 'scene');
  useChatStore.setState({ messages: useChatStore.getState().messages.map(message => ({ ...message, deliveryState: 'failed', replyErrorCode: 'LLM-2001' })), isAwaitingHumanizedReply: false });
  chatApi.sendMessage = async (...args) => { requests.push(args); return ack; };
  await useChatStore.getState().retryMessage(10001, '501', '玩家', 901);
  assert.equal(requests.at(-1)[8], 'action');
  useChatStore.getState().appendHumanizedReplyPart(10001, {
    role_id: 10001, chapter_id: 901, lineage_id: 'scene-line', job_id: 77, history_id: 502,
    content: '她抬起头。', message_type: 'action', interaction_mode: 'scene', part_index: 0, part_count: 1,
  }, 901);
  assert.equal(useChatStore.getState().messages.at(-1).messageType, 'action');
  assert.equal(useChatStore.getState().messages.at(-1).interactionMode, 'scene');
});
