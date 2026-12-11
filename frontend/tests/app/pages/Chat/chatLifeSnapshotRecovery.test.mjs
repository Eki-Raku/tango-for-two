import assert from "node:assert/strict";
import test from "node:test";
import { createLifeSnapshotFixture, deferred, snapshot } from "./chatLifeSnapshotTestSupport.mjs";

// Initial status, focus, world, deadline and minute polling all use the same queue.
// APIs and time are isolated; the production hook and presence parser run unchanged.
test("a hung life read times out, retains history, and focus recovers without abort compliance", async () => {
  const hung = deferred(), fresh = deferred();
  const f = createLifeSnapshotFixture(async index => index === 1 ? snapshot() : index === 2 ? hung.promise : fresh.promise);
  try {
    await f.settle(); await f.event("focus");
    assert.equal(f.view().lifeSnapshotStatus, "updating");
    await f.advance(f.timeout);
    assert.equal(f.view().lifeSnapshotStatus, "historical");
    assert.equal(f.view().lifeSnapshot.current_activity, "上次确认的生活状态");
    assert.equal(f.calls[1][2].signal.aborted, true);
    await f.event("focus");
    assert.equal(f.calls.length, 3);
    hung.resolve(snapshot(7, "超时后迟到的状态")); await f.settle();
    assert.equal(f.view().lifeSnapshot.current_activity, "上次确认的生活状态");
    assert.equal(f.calls.length, 3, "old finally must not release the newer pending request");
    fresh.resolve(snapshot(7, "重新确认的状态")); await f.settle();
    assert.equal(f.view().lifeSnapshot.current_activity, "重新确认的状态");
    assert.equal(f.view().lifeSnapshotStatus, "current");
  } finally { f.unmount(); }
});

test("focus and world during a hung header schedule only one bounded follow-up", async () => {
  const hung = deferred();
  const f = createLifeSnapshotFixture(async index => snapshot(7, `快照${index}`), async index => index === 2 ? hung.promise : null);
  try {
    await f.settle(); await f.event("focus");
    await f.event("focus"); await f.event("t2-world-state-changed", { roleId: 7 });
    assert.equal(f.presenceCalls.length, 2);
    assert.equal(f.calls.length, 1);
    await f.advance(f.timeout);
    assert.equal(f.presenceCalls.length, 3);
    assert.equal(f.presenceCalls[1][2].signal.aborted, true);
    assert.equal(f.calls.length, 2);
    assert.equal(f.view().lifeSnapshotStatus, "current");
    hung.resolve({ kind: "available", label: "过期的有空" }); await f.settle();
    assert.notEqual(f.header().label, "过期的有空");
    await f.advance(f.timeout * 2);
    assert.equal(f.presenceCalls.length, 3, "only the original minute poll remains");
  } finally { f.unmount(); }
});

test("a hung initial header times out to unknown, permits life reading, and focus can retry", async () => {
  const hung = deferred();
  const f = createLifeSnapshotFixture(async index => snapshot(7, `快照${index}`), async index => index === 1 ? hung.promise : null);
  try {
    await f.settle();
    assert.equal(f.presenceCalls.length, 1);
    assert.equal(f.calls.length, 0);
    await f.advance(f.timeout);
    assert.equal(f.presenceCalls[0][2].signal.aborted, true);
    assert.equal(f.presenceCalls[0][2].expectedSessionId, "synthetic-session");
    assert.equal(f.header().kind, "unknown");
    assert.equal(f.calls.length, 1);
    await f.event("focus"); assert.equal(f.presenceCalls.length, 2);
    assert.equal(f.calls.length, 2);
    hung.resolve({ kind: "occupied", label: "迟到页头" }); await f.settle();
    assert.equal(f.calls.length, 2);
    assert.notEqual(f.header().label, "迟到页头");
  } finally { f.unmount(); }
});

test("a timed-out header cannot release or overwrite the next header read", async () => {
  const old = deferred(), next = deferred();
  const f = createLifeSnapshotFixture(async () => snapshot(), async index => index === 1 ? old.promise : index === 2 ? next.promise : null);
  try {
    await f.settle(); await f.advance(f.timeout);
    await f.event("focus"); assert.equal(f.presenceCalls.length, 2);
    old.resolve({ kind: "blocked", label: "过期页头" }); await f.settle();
    await f.event("focus");
    assert.equal(f.presenceCalls.length, 2, "old finally must not unlock the newer header");
    next.resolve({ kind: "available", label: "已失效的中间结果" }); await f.settle();
    assert.equal(f.presenceCalls.length, 3, "latest queued trigger gets one fresh header");
    assert.equal(f.header().kind, "unknown");
    assert.equal(f.view().lifeSnapshotStatus, "current");
  } finally { f.unmount(); }
});

test("world refresh cancels the previous life read even when transport ignores abort", async () => {
  const old = deferred(), next = deferred();
  const f = createLifeSnapshotFixture(async index => index === 1 ? old.promise : next.promise);
  try {
    await f.settle(); await f.event("t2-world-state-changed", { roleId: 7 });
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[0][2].signal.aborted, true);
    old.resolve(snapshot(7, "过期生活状态")); await f.settle();
    assert.equal(f.view().lifeSnapshot, null);
    next.resolve(snapshot(7, "当前生活状态")); await f.settle();
    assert.equal(f.view().lifeSnapshot.current_activity, "当前生活状态");
    assert.equal(f.view().lifeSnapshotStatus, "current");
  } finally { f.unmount(); }
});

test("an expired activity refreshes once, then retains history if the life read times out", async () => {
  const f = createLifeSnapshotFixture(async index => index === 1
    ? { ...snapshot(), current_activity_until: new Date(1_800_000_000_200).toISOString() } : deferred().promise);
  try {
    await f.settle(); await f.advance(200);
    assert.equal(f.calls.length, 2);
    assert.equal(f.view().lifeSnapshotStatus, "updating");
    await f.advance(f.timeout);
    assert.equal(f.view().lifeSnapshotStatus, "historical");
    await f.advance(f.timeout * 2);
    assert.equal(f.calls.length, 2);
  } finally { f.unmount(); }
});

test("there is one shared minute poll for header and life", async () => {
  const f = createLifeSnapshotFixture(async () => snapshot());
  try {
    await f.settle();
    assert.equal(f.presenceCalls.length, 1); assert.equal(f.calls.length, 1);
    await f.advance(59_999);
    assert.equal(f.presenceCalls.length, 1); assert.equal(f.calls.length, 1);
    await f.advance(1);
    assert.equal(f.presenceCalls.length, 2); assert.equal(f.calls.length, 2);
    await f.advance(60_000);
    assert.equal(f.presenceCalls.length, 3); assert.equal(f.calls.length, 3);
  } finally { f.unmount(); }
});

for (const next of [{ roleId: 8 }, { accountId: "other-account" }, { sessionId: "other-session" }, { backendPath: "https://other.example.test" }]) {
  test(`request ownership survives scope changes: ${JSON.stringify(next)}`, async () => {
    const old = deferred(), f = createLifeSnapshotFixture(async index => index === 1 ? old.promise : snapshot(next.roleId || 7, "新范围状态"));
    try {
      await f.settle(); await f.change(next);
      assert.equal(f.calls[0][2].signal.aborted, true);
      assert.equal(f.view().lifeSnapshot.current_activity, "新范围状态");
      old.resolve(snapshot(7, "旧范围迟到")); await f.settle();
      assert.equal(f.view().lifeSnapshot.current_activity, "新范围状态");
      assert.equal(f.calls.length, 2);
    } finally { f.unmount(); }
  });
}

test("disconnect aborts an uncooperative header and clears its timer, poll and listeners", async () => {
  const f = createLifeSnapshotFixture(() => deferred().promise, () => deferred().promise);
  await f.settle();
  assert.equal(f.timers(), 2, "header deadline and the single minute poll");
  await f.change({ remoteReady: false });
  assert.equal(f.presenceCalls[0][2].signal.aborted, true);
  assert.equal(f.view().lifeSnapshot, null);
  assert.equal(f.timers(), 0);
  assert.equal(f.listenerCount(), 0);
  f.unmount(); await f.settle();
});

test("unmount aborts an uncooperative life read and clears its timer, poll and listeners", async () => {
  const f = createLifeSnapshotFixture(() => deferred().promise);
  await f.settle();
  assert.equal(f.timers(), 2, "life deadline and the single minute poll");
  f.unmount(); await f.settle();
  assert.equal(f.calls[0][2].signal.aborted, true);
  assert.equal(f.timers(), 0);
  assert.equal(f.listenerCount(), 0);
});
