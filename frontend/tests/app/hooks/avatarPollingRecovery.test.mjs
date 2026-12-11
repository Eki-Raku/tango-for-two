import assert from "node:assert/strict";
import test from "node:test";
import { createPollingFixture } from "./avatarPollingTestSupport.mjs";

const task = (state, role = 42) => ({ task_id: `task-${role}`, role_id: role, state, phase: state === "succeeded" ? "done" : "generating", application_status: state === "succeeded" ? "applied" : "pending" });
const disconnected = () => { throw new Error("无法连接后端服务"); };

test("temporary disconnection recovers without reload and terminal stops polling", async () => {
  const f = createPollingFixture(async n => n === 2 ? disconnected() : [task(n >= 4 ? "succeeded" : "running")]);
  await f.settle(); await f.advance(20);
  assert.ok(f.view().error); assert.equal(f.view().tasks[0].state, "running");
  await f.advance(40); assert.equal(f.view().error, "");
  await f.advance(20); assert.equal(f.view().tasks[0].application_status, "applied");
  const count = f.calls.length; await f.advance(100000); assert.equal(f.calls.length, count);
  assert.equal(f.timers(), 0); assert.equal(f.starts.length, 0); f.unmount();
});

test("initial status failure also retries and accepts a failed terminal", async () => {
  const f = createPollingFixture(async n => n === 1 ? disconnected() : [task("failed")]);
  await f.settle(); assert.ok(f.view().error);
  await f.advance(40); assert.equal(f.view().tasks[0].state, "failed"); assert.equal(f.view().error, "");
  await f.advance(100000); assert.equal(f.calls.length, 2); f.unmount();
});

test("six failures pause auto retries; online resumes status without generation", async () => {
  let online = false;
  const f = createPollingFixture(async () => online ? [task("succeeded")] : disconnected());
  await f.settle(); await f.advance(100000);
  assert.equal(f.calls.length, 6); assert.match(f.view().error, /状态刷新已暂停/);
  await f.advance(100000); assert.equal(f.calls.length, 6);
  online = true; await f.event("online");
  assert.equal(f.view().error, ""); assert.equal(f.view().tasks[0].state, "succeeded");
  assert.equal(f.starts.length, 0); f.unmount();
});

test("pending reads are shared and deadline abort prevents overlapping polls", async () => {
  const f = createPollingFixture((_n, _role, _backend, signal) => new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(new Error("状态请求超时")), { once: true });
  }));
  await f.settle(); void f.view().refresh(); void f.view().refresh();
  await f.advance(14999); assert.equal(f.calls.length, 1);
  await f.advance(1); assert.match(f.view().error, /自动重试/);
  await f.advance(40); assert.equal(f.calls.length, 2); f.unmount();
  assert.equal(f.calls[1][2].aborted, true);
});

test("leaving stops reads and returning fetches the completed durable task", async () => {
  let finished = false;
  const f = createPollingFixture(async () => [task(finished ? "succeeded" : "running")]);
  await f.settle(); await f.change({ enabled: false });
  const before = f.calls.length; await f.advance(100000); assert.equal(f.calls.length, before);
  finished = true; await f.change({ enabled: true });
  assert.equal(f.view().tasks[0].state, "succeeded"); assert.equal(f.view().error, "");
  await f.advance(100000); assert.equal(f.calls.length, before + 1); f.unmount();
});

test("A to B to A rejects an old response and keeps the current terminal", async () => {
  let finishOld;
  const f = createPollingFixture((n, role) => n === 1 ? new Promise(resolve => { finishOld = resolve; }) : Promise.resolve([task("succeeded", role)]));
  await f.settle(); await f.change({ roleId: 7 }); await f.change({ roleId: 42 });
  finishOld([task("running")]); await f.settle();
  assert.equal(f.view().tasks[0].state, "succeeded"); assert.equal(f.view().tasks[0].role_id, 42);
  assert.equal(f.view().error, ""); f.unmount(); await f.advance(100000); assert.equal(f.calls.length, 3);
});

test("account-wide polling continues for another role until all tasks terminal", async () => {
  const f = createPollingFixture(async n => [task("succeeded"), task(n > 1 ? "failed" : "pending", 7)], { roleId: undefined });
  await f.settle(); await f.advance(20);
  assert.equal(f.view().tasks[1].state, "failed"); await f.advance(100000); assert.equal(f.calls.length, 2); f.unmount();
});

test("a failed focus refresh of an already terminal task retries and clears its warning", async () => {
  const f = createPollingFixture(async n => n === 2 ? disconnected() : [task("succeeded")]);
  await f.settle(); await f.event("focus"); assert.ok(f.view().error);
  await f.advance(40); assert.equal(f.view().error, ""); assert.equal(f.view().tasks[0].state, "succeeded");
  await f.advance(100000); assert.equal(f.calls.length, 3); f.unmount();
});

test("starting a new durable task invalidates an older status read without stalling", async () => {
  let finishOld;
  const f = createPollingFixture(n => n === 1 ? new Promise(resolve => { finishOld = resolve; }) : Promise.resolve([task("succeeded")]));
  await f.settle(); await f.view().start(42); await f.settle(); await f.advance(20);
  finishOld([task("running")]); await f.settle();
  assert.equal(f.view().tasks[0].state, "succeeded"); assert.deepEqual(f.starts, [42]);
  assert.equal(f.calls.length, 2); f.unmount();
});

test("another page starting a task requests a fresh snapshot after an older in-flight read", async () => {
  let finishOld;
  const f = createPollingFixture(n => n === 1 ? new Promise(resolve => { finishOld = resolve; }) : Promise.resolve([task(n === 2 ? "running" : "succeeded")]));
  await f.settle(); await f.event("t2-avatar-task-started");
  finishOld([task("succeeded")]); await f.settle();
  assert.equal(f.calls.length, 2); assert.equal(f.view().tasks[0].state, "running");
  await f.advance(20); assert.equal(f.view().tasks[0].state, "succeeded");
  assert.equal(f.starts.length, 0); f.unmount();
});
