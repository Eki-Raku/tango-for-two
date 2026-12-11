// Unit tests for taskPolling.js (Commit 13).
//
// pollOnce / sendCancel / sendSkipSearch / startProfile / startMemory are
// all pure async wrappers around an injected API client. Tests use a fake
// API so we exercise the full dispatch sequence without a network.

import test from "node:test";
import assert from "node:assert/strict";

import {
  pollOnce,
  sendCancel,
  sendSkipSearch,
  startProfile,
  resumeTask,
  startMemory,
} from "../../../../app/features/role-workshop/taskPolling.ts";

test("resumeTask reattaches to a durable task and seeds its current envelope", async () => {
  const actions = [];
  const api = fakeApi({
    getTask: async () => ({
      status: "ok",
      data: fakeEnvelope({ task_id: "persisted-1", state: "running" }),
    }),
  });
  const result = await resumeTask(api, "persisted-1", "profile", (action) => actions.push(action), 1);
  assert.deepEqual(result, { restored: true, permanentError: false, error: null });
  assert.equal(actions[0].type, "RESUME_REQUESTED");
  assert.equal(actions[0].ticket, 1);
  assert.equal(actions[0].taskId, "persisted-1");
  assert.equal(actions[1].type, "POLL_OK");
});

test("resumeTask clears an expired durable task", async () => {
  const actions = [];
  const api = fakeApi({
    getTask: async () => ({ status: "error", error_code: "WS-1101", error_message: "expired" }),
  });
  const result = await resumeTask(api, "expired-1", "profile", (action) => actions.push(action), 1);
  assert.equal(result.permanentError, true);
  assert.deepEqual(actions.map((action) => action.type), ["RESUME_REQUESTED", "RESET"]);
});

// ---------- helpers ----------

function makeRecorder() {
  const events = [];
  const dispatch = (action) => events.push(action);
  return { events, dispatch };
}

function fakeEnvelope(overrides = {}) {
  return {
    task_id: "t1",
    kind: "profile",
    state: "running",
    phase: "fan_out",
    started_at_ms: 1000,
    finished_at_ms: null,
    elapsed_ms: 100,
    shards: [{ key: "background", state: "running" }],
    progress: { completed: 0, total: 6 },
    result: null,
    error: null,
    warnings: [],
    ...overrides,
  };
}

function fakeApi(overrides = {}) {
  return {
    startProfileTask: async () => ({
      status: "ok",
      data: fakeEnvelope({ kind: "profile" }),
    }),
    startMemoryTask: async () => ({
      status: "ok",
      data: fakeEnvelope({ kind: "memory", task_id: "tm" }),
    }),
    getTask: async () => ({ status: "ok", data: fakeEnvelope() }),
    cancelTask: async () => ({
      status: "ok",
      data: fakeEnvelope({ state: "cancelling" }),
    }),
    skipSearch: async () => ({
      status: "ok",
      data: fakeEnvelope({ phase: "fan_out" }),
    }),
    ...overrides,
  };
}

// ---------- pollOnce ----------

test("pollOnce dispatches POLL_OK on success", async () => {
  const { events, dispatch } = makeRecorder();
  const api = fakeApi();
  const out = await pollOnce(api, "t1", dispatch);
  assert.equal(out.ok, true);
  assert.equal(out.permanentError, false);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "POLL_OK");
  assert.equal(events[0].envelope.task_id, "t1");
});

test("pollOnce dispatches POLL_ERR on error envelope", async () => {
  const { events, dispatch } = makeRecorder();
  const api = fakeApi({
    getTask: async () => ({
      status: "error",
      error_code: "WS-9999",
      error_message: "transient",
    }),
  });
  const out = await pollOnce(api, "t1", dispatch);
  assert.equal(out.ok, false);
  assert.equal(out.permanentError, false);
  assert.equal(events[0].type, "POLL_ERR");
});

test("pollOnce flags WS-1101 (task not found) as permanent error", async () => {
  const { events, dispatch } = makeRecorder();
  const api = fakeApi({
    getTask: async () => ({
      status: "error",
      error_code: "WS-1101",
      error_message: "not found",
    }),
  });
  const out = await pollOnce(api, "t1", dispatch);
  assert.equal(out.ok, false);
  assert.equal(out.permanentError, true);
  assert.equal(events[0].type, "POLL_ERR");
});

test("pollOnce dispatches POLL_ERR on thrown exception (network failure)", async () => {
  const { events, dispatch } = makeRecorder();
  const api = fakeApi({
    getTask: async () => {
      throw new Error("network down");
    },
  });
  const out = await pollOnce(api, "t1", dispatch);
  assert.equal(out.ok, false);
  assert.equal(out.permanentError, false);
  assert.equal(events[0].type, "POLL_ERR");
});

// ---------- sendCancel ----------

test("sendCancel dispatches CANCEL_REQUESTED before the HTTP call", async () => {
  const { events, dispatch } = makeRecorder();
  let httpCalled = false;
  const api = fakeApi({
    cancelTask: async () => {
      // By the time the HTTP call resolves, the local flag should already be set.
      assert.ok(events.some((e) => e.type === "CANCEL_REQUESTED"));
      httpCalled = true;
      return { status: "ok", data: fakeEnvelope() };
    },
  });
  await sendCancel(api, "t1", dispatch);
  assert.ok(httpCalled);
  assert.equal(events[0].type, "CANCEL_REQUESTED");
});

test("sendCancel swallows HTTP errors (does not POLL_ERR)", async () => {
  const { events, dispatch } = makeRecorder();
  const api = fakeApi({
    cancelTask: async () => {
      throw new Error("oops");
    },
  });
  await sendCancel(api, "t1", dispatch);
  // Only the local flag dispatch — no POLL_ERR overlay on the cadence.
  assert.deepEqual(
    events.map((e) => e.type),
    ["CANCEL_REQUESTED"],
  );
});

// ---------- sendSkipSearch ----------

test("sendSkipSearch dispatches SKIP_SEARCH_REQUESTED before HTTP", async () => {
  const { events, dispatch } = makeRecorder();
  const api = fakeApi();
  await sendSkipSearch(api, "t1", dispatch);
  assert.equal(events[0].type, "SKIP_SEARCH_REQUESTED");
});

test("sendSkipSearch returns HTTP failure for retry feedback", async () => {
  const { events, dispatch } = makeRecorder();
  const api = fakeApi({
    skipSearch: async () => {
      throw new Error("oops");
    },
  });
  assert.equal(await sendSkipSearch(api, "t1", dispatch), "oops");
  assert.deepEqual(
    events.map((e) => e.type),
    ["SKIP_SEARCH_REQUESTED"],
  );
});

// ---------- startProfile / startMemory ----------

test("startProfile dispatches INIT then POLL_OK and returns the task id", async () => {
  const { events, dispatch } = makeRecorder();
  const api = fakeApi();
  const result = await startProfile(
    api,
    { name: "丛雨", sourceWork: "千恋万花", immersion: true },
    dispatch,
  );
  assert.equal(result.taskId, "t1");
  assert.equal(result.error, null);
  assert.equal(events[0].type, "INIT");
  assert.equal(events[0].kind, "profile");
  assert.equal(events[0].taskId, "t1");
  assert.equal(events[1].type, "POLL_OK");
});

test("startProfile keeps an explicit skip-search recovery choice", async () => {
  let received = null;
  const api = fakeApi({
    startProfileTask: async (input) => {
      received = input;
      return { status: "ok", data: fakeEnvelope() };
    },
  });
  await startProfile(
    api,
    { name: "芙莉莲", sourceWork: "葬送的芙莉莲", immersion: true, skipSearch: true },
    () => {},
  );
  assert.equal(received.skipSearch, true);
});

test("startMemory uses 'memory' kind and the memory endpoint", async () => {
  const { events, dispatch } = makeRecorder();
  let memoryHit = false;
  const api = fakeApi({
    startProfileTask: async () => {
      throw new Error("must not call profile endpoint");
    },
    startMemoryTask: async () => {
      memoryHit = true;
      return { status: "ok", data: fakeEnvelope({ kind: "memory", task_id: "tm" }) };
    },
  });
  const result = await startMemory(
    api,
    {
      name: "丛雨",
      sourceWork: "千恋万花",
      immersion: true,
      profile: { background: "x" },
    },
    dispatch,
  );
  assert.ok(memoryHit);
  assert.equal(result.taskId, "tm");
  assert.equal(events[0].kind, "memory");
});

test("startProfile returns error_message on error envelope, no INIT dispatched", async () => {
  const { events, dispatch } = makeRecorder();
  const api = fakeApi({
    startProfileTask: async () => ({
      status: "error",
      error_code: "WS-2002",
      error_message: "请先在设置里完成大模型与联网检索的填写",
    }),
  });
  const result = await startProfile(
    api,
    { name: "丛雨", sourceWork: "千恋万花", immersion: true },
    dispatch,
  );
  assert.equal(result.taskId, null);
  assert.match(result.error, /请先在设置/);
  assert.equal(events.length, 0);
});

test("startProfile returns error message on thrown exception", async () => {
  const { dispatch } = makeRecorder();
  const api = fakeApi({
    startProfileTask: async () => {
      throw new Error("network down");
    },
  });
  const result = await startProfile(
    api,
    { name: "丛雨", sourceWork: "千恋万花", immersion: true },
    dispatch,
  );
  assert.equal(result.taskId, null);
  assert.equal(result.error, "network down");
});

test("retrying an interrupted read keeps the original task across poll and restore", async () => {
  for (const read of [pollOnce, (api, id, dispatch, ticket) => resumeTask(api, id, "memory", dispatch, ticket)]) {
    const requests = [];
    const taskId = "existing-paid-task";
    const { events, dispatch } = makeRecorder();
    const api = fakeApi({
      getTask: async id => {
        requests.push(id);
        if (requests.length === 1) throw new TypeError();
        return { status: "ok", data: fakeEnvelope({ task_id: id, kind: "memory", state: "succeeded" }) };
      },
      startProfileTask: async () => assert.fail("a read must never start a profile task"),
      startMemoryTask: async () => assert.fail("a read must never start a memory task"),
    });
    const stalled = await read(api, taskId, dispatch, 42);
    assert.equal(stalled.permanentError, false);
    assert.equal(stalled.error, read === pollOnce ? "任务轮询失败" : "任务恢复失败，正在继续重试");
    assert.equal(events.at(-1).type, "POLL_ERR");
    assert.equal(events.at(-1).ticket, 42);
    const recovered = await read(api, taskId, dispatch, 42);
    assert.equal(recovered.ok ?? recovered.restored, true);
    assert.deepEqual(requests, [taskId, taskId]);
    assert.equal(events.at(-1).type, "POLL_OK");
    assert.equal(events.at(-1).envelope.task_id, taskId);
  }
});
