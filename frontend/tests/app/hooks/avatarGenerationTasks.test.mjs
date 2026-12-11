import assert from "node:assert/strict";
import test from "node:test";
import { readSourceFamily } from "../../helpers/readSourceFamily.mjs";

import {
  collectAvatarTaskTerminalEvents,
  collectUnhandledTerminalAvatarTasks,
  indexAvatarTasks,
  isAvatarTaskActive,
  normalizeAvatarTasks,
} from "../../../app/hooks/useAvatarGenerationTasks.ts";

// role.ts 的类型面拆分到 role.types.ts 后，契约测试统一走 family 读取。
const apiSource = readSourceFamily(new URL("../../../app/lib/api/role.ts", import.meta.url));

test("avatar task API exposes bounded recovery metadata", () => {
  assert.match(apiSource, /attempt_count:\s*number/);
  assert.match(apiSource, /last_attempt_at\?:\s*string\s*\|\s*null/);
});

test("avatar tasks are active only while pending or running", () => {
  assert.equal(isAvatarTaskActive({ state: "pending" }), true);
  assert.equal(isAvatarTaskActive({ state: "running" }), true);
  assert.equal(isAvatarTaskActive({ state: "succeeded" }), false);
  assert.equal(isAvatarTaskActive({ state: "failed" }), false);
});

test("latest task lookup is keyed by role id", () => {
  const first = { task_id: "a", role_id: 1, state: "running" };
  const second = { task_id: "b", role_id: 2, state: "failed" };
  const indexed = indexAvatarTasks([first, second]);

  assert.equal(indexed.get(1), first);
  assert.equal(indexed.get(2), second);
});

test("malformed avatar task payloads cannot crash role rendering", () => {
  assert.deepEqual(normalizeAvatarTasks({}), []);
  assert.deepEqual(normalizeAvatarTasks(null), []);

  const valid = { task_id: "task-1", role_id: 1, state: "running" };
  assert.deepEqual(
    normalizeAvatarTasks([valid, null, { task_id: "", role_id: 2, state: "running" }]),
    [valid],
  );
});

test("historical terminal avatar tasks are consumed without emitting events", () => {
  const historicalFailure = { task_id: "old-failed", role_id: 1, state: "failed" };
  const historicalSuccess = { task_id: "old-succeeded", role_id: 2, state: "succeeded" };
  const stillRunning = { task_id: "running", role_id: 3, state: "running" };
  const handled = new Set();
  const observedActive = new Set();
  const memory = {
    watchedTaskIds: new Set(),
    consumedTaskIds: new Set(),
  };

  const events = collectAvatarTaskTerminalEvents(
    [historicalFailure, historicalSuccess, stillRunning],
    handled,
    observedActive,
    memory,
  );

  assert.deepEqual(events, []);
  assert.equal(handled.has("old-failed"), true);
  assert.equal(handled.has("old-succeeded"), true);
  assert.equal(handled.has("running"), false);
  assert.equal(observedActive.has("running"), true);
  assert.equal(memory.consumedTaskIds.has("old-failed"), true);
  assert.equal(memory.consumedTaskIds.has("old-succeeded"), true);
  assert.deepEqual(
    collectAvatarTaskTerminalEvents([historicalFailure, historicalSuccess], handled, observedActive, memory),
    [],
  );
});

test("active avatar task can emit a terminal event after initial snapshot", () => {
  const handled = new Set();
  const observedActive = new Set();
  const memory = {
    watchedTaskIds: new Set(),
    consumedTaskIds: new Set(),
  };
  const running = { task_id: "live-task", role_id: 1, state: "running" };
  const failed = { ...running, state: "failed", error_message: "头像失败" };

  assert.deepEqual(collectAvatarTaskTerminalEvents([running], handled, observedActive, memory), []);
  const events = collectAvatarTaskTerminalEvents([failed], handled, observedActive, memory);

  assert.deepEqual(events, [failed]);
  assert.equal(handled.has("live-task"), true);
  assert.equal(memory.consumedTaskIds.has("live-task"), true);
  assert.deepEqual(collectAvatarTaskTerminalEvents([failed], handled, observedActive, memory), []);
});

test("watched avatar task emits terminal event on first snapshot after refresh", () => {
  const handled = new Set();
  const observedActive = new Set();
  const memory = {
    watchedTaskIds: new Set(["fresh-task"]),
    consumedTaskIds: new Set(),
  };
  const succeeded = {
    task_id: "fresh-task",
    role_id: 1,
    state: "succeeded",
    avatar_url: "/avatars/fresh.png",
  };

  const events = collectAvatarTaskTerminalEvents([succeeded], handled, observedActive, memory);

  assert.deepEqual(events, [succeeded]);
  assert.equal(memory.watchedTaskIds.has("fresh-task"), false);
  assert.equal(memory.consumedTaskIds.has("fresh-task"), true);
  assert.deepEqual(collectAvatarTaskTerminalEvents([succeeded], handled, observedActive, memory), []);
});

test("consumed avatar terminal task does not emit again after refresh", () => {
  const handled = new Set();
  const observedActive = new Set();
  const memory = {
    watchedTaskIds: new Set(["already-seen"]),
    consumedTaskIds: new Set(["already-seen"]),
  };
  const failed = { task_id: "already-seen", role_id: 1, state: "failed", error_message: "失败" };

  const events = collectAvatarTaskTerminalEvents([failed], handled, observedActive, memory);

  assert.deepEqual(events, []);
  assert.equal(memory.watchedTaskIds.has("already-seen"), false);
});
