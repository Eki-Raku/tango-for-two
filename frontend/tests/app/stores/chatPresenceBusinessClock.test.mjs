import { assert, afterEach, test, chatApi, useChatStore } from './chatStorePresence.support.mjs';
import { syncBusinessClock } from '../../../app/lib/business-clock.ts';
import { formatPresenceUntil, presenceFromQueuedAck } from '../../../app/stores/chat/presenceParsing.ts';
const realNow = Date.now;
const epoch = Date.parse('2026-10-16T14:32:32Z') / 1000;
function clock(businessEpoch = epoch) {
  Date.now = () => Date.parse('2026-10-08T12:00:00Z');
  syncBusinessClock(new Response('', { headers: { 'X-T2-Simulation-Time': String(businessEpoch) } }));
}
afterEach(() => { Date.now = realNow; syncBusinessClock(new Response('')); });
test('16 second simulated due stays available; real timestamp ordering is unchanged', () => {
  clock();
  const presence = presenceFromQueuedAck({ generation_due_at: epoch + 16 });
  assert.equal(presence.kind, 'available');
  assert.equal(presence.detail, undefined);
  assert.equal(presence.updatedAt, Date.now());
  assert.equal(formatPresenceUntil(epoch + 16, 'Asia/Shanghai'), undefined);
});
test('explicit account timezone controls ETA despite test process UTC-7 timezone', () => {
  clock();
  assert.equal(formatPresenceUntil(epoch + 120, 'Asia/Shanghai'), '预计 22:34 后看到');
  assert.equal(formatPresenceUntil(epoch + 120, 'America/Los_Angeles'), '预计 07:34 后看到');
  assert.equal(formatPresenceUntil(epoch + 120, 'invalid/timezone'), '预计 22:34 后看到');
});
test('cross-day and cross-year due includes date in account timezone', () => {
  clock(Date.parse('2026-10-16T15:59:30Z') / 1000);
  assert.equal(formatPresenceUntil(Date.parse('2026-10-16T16:01:00Z') / 1000, 'Asia/Shanghai'), '预计 2026/10/17 00:01 后看到');
  clock(Date.parse('2026-12-31T15:59:30Z') / 1000);
  assert.equal(formatPresenceUntil(Date.parse('2026-12-31T16:01:00Z') / 1000, 'Asia/Shanghai'), '预计 2027/1/1 00:01 后看到');
});
test('ordinary 45 and 90 second thresholds remain unchanged without simulation', () => {
  Date.now = () => epoch * 1000;
  syncBusinessClock(new Response(''));
  assert.equal(formatPresenceUntil(epoch + 45), undefined);
  assert.ok(formatPresenceUntil(epoch + 46));
  assert.equal(presenceFromQueuedAck({ generation_due_at: epoch + 90 }).kind, 'available');
  assert.equal(presenceFromQueuedAck({ generation_due_at: epoch + 91 }).kind, 'delayed');
});
test('active reply recovery uses business time; final of four parts clears waiting and ETA once', async () => {
  clock();
  const scope = { chapterId: 3, lineageId: 'fixture-line', latestHistoryId: 1 };
  useChatStore.setState({ loadedRoleId: 10001, requestedRoleId: 10001, loadedChapterId: 3, requestedChapterId: 3, conversationScopeByRoleId: { 10001: scope } });
  chatApi.fetchActiveReply = async () => ({ job_id: 21, role_id: 10001, chapter_id: 3, lineage_id: 'fixture-line', phase: 'queued', generation_due_at: epoch + 16 });
  await useChatStore.getState().hydrateActiveReply(10001, 3);
  assert.equal(useChatStore.getState().rolePresence.until, undefined);
  assert.equal(useChatStore.getState().isAwaitingHumanizedReply, true);
  useChatStore.setState({ rolePresence: { ...useChatStore.getState().rolePresence, until: epoch + 120 } });
  for (let part_index = 0; part_index < 4; part_index++) {
    const payload = { job_id: 21, role_id: 10001, chapter_id: 3, history_id: 395 + part_index, part_index, part_count: 4, content: 'fixture', event_id: `fixture-${part_index}` };
    useChatStore.getState().appendHumanizedReplyPart(10001, payload, 3);
    assert.equal(useChatStore.getState().isAwaitingHumanizedReply, part_index < 3);
    if (part_index === 3) useChatStore.getState().appendHumanizedReplyPart(10001, payload, 3);
  }
  assert.equal(useChatStore.getState().rolePresence.until, undefined);
  assert.equal(useChatStore.getState().messages.length, 4);
});
