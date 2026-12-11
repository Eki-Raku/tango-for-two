// Unit tests for useWorkshopTaskReducer.js (Commit 12).
//
// The reducer is pure — these tests are deterministic and cover:
//   - INIT / RESET / POLL_OK / POLL_ERR / CANCEL_REQUESTED / SKIP_SEARCH_REQUESTED
//   - Stale-poll guard (envelope.task_id mismatch)
//   - Optimistic flag clearing when the server catches up
//   - View-model derivers: effectiveTaskState, isCancelEnabled,
//     isSkipSearchVisible/Enabled, pollDelayMs, shouldPoll, computeProgress

import test from "node:test";
import assert from "node:assert/strict";

import {
  computeProgress,
  effectiveTaskState,
  initialTaskState,
  isCancelEnabled,
  isSkipSearchEnabled,
  isSkipSearchVisible,
  isTerminal,
  pollDelayMs,
  shouldPoll,
  workshopTaskReducer,
} from "../../../../app/features/role-workshop/useWorkshopTaskReducer.ts";

// ---------- helpers ----------

function envelope(overrides = {}) {
  return {
    task_id: "t1",
    kind: "profile",
    state: "running",
    phase: "fan_out",
    started_at_ms: 1000,
    finished_at_ms: null,
    elapsed_ms: 500,
    shards: [
      { key: "background", state: "running" },
      { key: "appearance", state: "pending" },
      { key: "speech_pattern", state: "pending" },
      { key: "world_setting", state: "pending" },
      { key: "extra_rules", state: "pending" },
      { key: "personality", state: "pending" },
    ],
    progress: { completed: 0, total: 6 },
    result: null,
    error: null,
    warnings: [],
    ...overrides,
  };
}

function init(taskId = "t1", kind = "profile") {
  return workshopTaskReducer(initialTaskState, {
    type: "INIT",
    taskId,
    kind,
  });
}

// ---------- INIT / RESET ----------

test("INIT seeds taskId and kind, clears prior state", () => {
  const dirty = {
    ...initialTaskState,
    envelope: envelope({ task_id: "old" }),
    localCancelRequested: true,
    consecutivePollErrors: 5,
  };
  const next = workshopTaskReducer(dirty, {
    type: "INIT",
    taskId: "t-new",
    kind: "memory",
  });
  assert.equal(next.taskId, "t-new");
  assert.equal(next.kind, "memory");
  assert.equal(next.envelope, null);
  assert.equal(next.localCancelRequested, false);
  assert.equal(next.consecutivePollErrors, 0);
});

test("RESET returns initial state regardless of input", () => {
  const dirty = {
    ...initialTaskState,
    taskId: "t1",
    kind: "profile",
    envelope: envelope(),
    consecutivePollErrors: 9,
  };
  assert.deepEqual(
    workshopTaskReducer(dirty, { type: "RESET" }),
    initialTaskState,
  );
});

// ---------- POLL_OK ----------

test("POLL_OK with matching task_id stores envelope and resets error counter", () => {
  let s = init("t1");
  s = workshopTaskReducer(s, { type: "POLL_ERR" });
  s = workshopTaskReducer(s, { type: "POLL_ERR" });
  assert.equal(s.consecutivePollErrors, 2);
  s = workshopTaskReducer(s, { type: "POLL_OK", envelope: envelope({ task_id: "t1" }) });
  assert.equal(s.consecutivePollErrors, 0);
  assert.equal(s.envelope.task_id, "t1");
});

test("POLL_OK with mismatched task_id is ignored (stale guard)", () => {
  const s = init("t1");
  const next = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({ task_id: "t-different" }),
  });
  assert.equal(next, s);
});

test("POLL_OK clears localCancelRequested once server reaches cancelling", () => {
  let s = init("t1");
  s = workshopTaskReducer(s, { type: "CANCEL_REQUESTED" });
  assert.equal(s.localCancelRequested, true);
  s = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({ state: "cancelling" }),
  });
  assert.equal(s.localCancelRequested, false);
});

test("POLL_OK keeps localCancelRequested while envelope still says running", () => {
  let s = init("t1");
  s = workshopTaskReducer(s, { type: "CANCEL_REQUESTED" });
  s = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({ state: "running" }),
  });
  assert.equal(s.localCancelRequested, true);
});

test("POLL_OK clears localSkipRequested when field generation starts", () => {
  let s = init("t1");
  s = workshopTaskReducer(s, { type: "SKIP_SEARCH_REQUESTED" });
  s = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({ phase: "fan_out" }),
  });
  assert.equal(s.localSkipRequested, false);
});

test("POLL_OK keeps localSkipRequested while still in search phase", () => {
  let s = init("t1");
  s = workshopTaskReducer(s, { type: "SKIP_SEARCH_REQUESTED" });
  s = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({ phase: "search" }),
  });
  assert.equal(s.localSkipRequested, true);
});

// ---------- POLL_ERR ----------

test("POLL_ERR increments consecutivePollErrors", () => {
  let s = init();
  s = workshopTaskReducer(s, { type: "POLL_ERR" });
  s = workshopTaskReducer(s, { type: "POLL_ERR" });
  s = workshopTaskReducer(s, { type: "POLL_ERR" });
  assert.equal(s.consecutivePollErrors, 3);
});

// ---------- CANCEL_REQUESTED / SKIP_SEARCH_REQUESTED ----------

test("CANCEL_REQUESTED sets localCancelRequested only", () => {
  const s = init();
  const next = workshopTaskReducer(s, { type: "CANCEL_REQUESTED" });
  assert.equal(next.localCancelRequested, true);
  assert.equal(next.localSkipRequested, false);
});

test("SKIP_SEARCH_REQUESTED sets localSkipRequested only", () => {
  const s = init();
  const next = workshopTaskReducer(s, { type: "SKIP_SEARCH_REQUESTED" });
  assert.equal(next.localSkipRequested, true);
  assert.equal(next.localCancelRequested, false);
});

// ---------- isTerminal ----------

test("isTerminal recognizes the 3 terminal states", () => {
  assert.equal(isTerminal("succeeded"), true);
  assert.equal(isTerminal("failed"), true);
  assert.equal(isTerminal("cancelled"), true);
  assert.equal(isTerminal("running"), false);
  assert.equal(isTerminal("pending"), false);
  assert.equal(isTerminal("cancelling"), false);
  assert.equal(isTerminal(null), false);
  assert.equal(isTerminal(undefined), false);
});

// ---------- effectiveTaskState ----------

test("effectiveTaskState is null pre-first-poll", () => {
  const s = init();
  assert.equal(effectiveTaskState(s), null);
});

test("effectiveTaskState is server state when no local flag", () => {
  let s = init();
  s = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({ state: "running" }),
  });
  assert.equal(effectiveTaskState(s), "running");
});

test("effectiveTaskState shows 'cancelling' optimistically when user clicked cancel", () => {
  let s = init();
  s = workshopTaskReducer(s, { type: "CANCEL_REQUESTED" });
  s = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({ state: "running" }),
  });
  assert.equal(effectiveTaskState(s), "cancelling");
});

test("effectiveTaskState does NOT override terminal states with optimism", () => {
  let s = init();
  s = workshopTaskReducer(s, { type: "CANCEL_REQUESTED" });
  s = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({ state: "succeeded" }),
  });
  // localCancelRequested was cleared by POLL_OK (not 'cancelling' / 'cancelled')
  // — actually it IS still set because the clearing rule only fires for cancel paths.
  // Let's check the semantics here precisely: terminal != cancelling, so the flag
  // stays — but effectiveTaskState's override only kicks in for state==="running".
  assert.equal(effectiveTaskState(s), "succeeded");
});

// ---------- isCancelEnabled ----------

test("isCancelEnabled is true pre-first-poll (allows cancel before runner kicks)", () => {
  const s = init();
  assert.equal(isCancelEnabled(s), true);
});

test("isCancelEnabled is true while running", () => {
  let s = init();
  s = workshopTaskReducer(s, { type: "POLL_OK", envelope: envelope({ state: "running" }) });
  assert.equal(isCancelEnabled(s), true);
});

test("isCancelEnabled is false while cancelling", () => {
  let s = init();
  s = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({ state: "cancelling" }),
  });
  assert.equal(isCancelEnabled(s), false);
});

test("isCancelEnabled is false in any terminal state", () => {
  for (const term of ["succeeded", "failed", "cancelled"]) {
    let s = init();
    s = workshopTaskReducer(s, {
      type: "POLL_OK",
      envelope: envelope({ state: term }),
    });
    assert.equal(isCancelEnabled(s), false, `for state=${term}`);
  }
});

test("isCancelEnabled is false right after user clicks cancel (de-bounce)", () => {
  let s = init();
  s = workshopTaskReducer(s, { type: "POLL_OK", envelope: envelope({ state: "running" }) });
  s = workshopTaskReducer(s, { type: "CANCEL_REQUESTED" });
  assert.equal(isCancelEnabled(s), false);
});

// ---------- isSkipSearchVisible / Enabled ----------

test("isSkipSearchVisible is false for memory tasks", () => {
  let s = init("t1", "memory");
  s = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({ kind: "memory", phase: "fan_out" }),
  });
  assert.equal(isSkipSearchVisible(s), false);
});

test("isSkipSearchVisible requires explicit search and no started field", () => {
  let s = init();
  s = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({ phase: "search", shards: [{ key: "background", state: "pending" }] }),
  });
  assert.equal(isSkipSearchVisible(s), true);
  assert.equal(computeProgress(s), 0, "search must not count field generation progress");
  s = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({ phase: "fan_out", shards: [{ key: "background", state: "pending" }] }),
  });
  assert.equal(isSkipSearchVisible(s), false, "pending fields do not imply search");
  s = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({ phase: "fan_out", shards: [{ key: "background", state: "running" }] }),
  });
  assert.equal(isSkipSearchVisible(s), false);
});

test("isSkipSearchVisible is false once phase moves to post", () => {
  let s = init();
  s = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({ phase: "post" }),
  });
  assert.equal(isSkipSearchVisible(s), false);
});

test("isSkipSearchEnabled is false right after user clicked it (de-bounce)", () => {
  let s = init();
  s = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({
      phase: "search",
      shards: [{ key: "background", state: "pending" }],
    }),
  });
  s = workshopTaskReducer(s, { type: "SKIP_SEARCH_REQUESTED" });
  assert.equal(isSkipSearchEnabled(s), false);
});

test("isSkipSearchVisible is false when all shards already finished", () => {
  let s = init();
  s = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({
      phase: "fan_out",
      shards: [
        { key: "background", state: "succeeded" },
        { key: "appearance", state: "succeeded" },
        { key: "speech_pattern", state: "succeeded" },
        { key: "world_setting", state: "succeeded" },
        { key: "extra_rules", state: "succeeded" },
        { key: "personality", state: "succeeded" },
      ],
    }),
  });
  assert.equal(isSkipSearchVisible(s), false);
});

// ---------- pollDelayMs ----------

test("pollDelayMs is 1s with no errors", () => {
  assert.equal(pollDelayMs(initialTaskState), 1000);
});

test("pollDelayMs backs off 2s, 4s, 8s, 16s, 16s (capped)", () => {
  const expected = [2000, 4000, 8000, 16000, 16000, 16000];
  for (let i = 0; i < expected.length; i++) {
    let s = init();
    for (let n = 0; n <= i; n++) {
      s = workshopTaskReducer(s, { type: "POLL_ERR" });
    }
    assert.equal(pollDelayMs(s), expected[i], `errors=${i + 1}`);
  }
});

// ---------- shouldPoll ----------

test("shouldPoll is false when there is no task", () => {
  assert.equal(shouldPoll(initialTaskState), false);
});

test("shouldPoll is true when task initialized but no envelope yet", () => {
  assert.equal(shouldPoll(init()), true);
});

test("shouldPoll is true while running", () => {
  let s = init();
  s = workshopTaskReducer(s, { type: "POLL_OK", envelope: envelope({ state: "running" }) });
  assert.equal(shouldPoll(s), true);
});

test("shouldPoll is false after terminal state", () => {
  for (const term of ["succeeded", "failed", "cancelled"]) {
    let s = init();
    s = workshopTaskReducer(s, {
      type: "POLL_OK",
      envelope: envelope({ state: term }),
    });
    assert.equal(shouldPoll(s), false, `for state=${term}`);
  }
});

// ---------- computeProgress ----------

test("computeProgress is 0 with no envelope", () => {
  assert.equal(computeProgress(initialTaskState), 0);
});

test("computeProgress is 100 when succeeded", () => {
  let s = init();
  s = workshopTaskReducer(s, { type: "POLL_OK", envelope: envelope({ state: "succeeded" }) });
  assert.equal(computeProgress(s), 100);
});

test("computeProgress is 0 when failed/cancelled (visual reset, not partial credit)", () => {
  for (const term of ["failed", "cancelled"]) {
    let s = init();
    s = workshopTaskReducer(s, {
      type: "POLL_OK",
      envelope: envelope({ state: term }),
    });
    assert.equal(computeProgress(s), 0, `for state=${term}`);
  }
});

test("computeProgress: six running profile shards do not jump to half complete", () => {
  let s = init();
  s = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({
      shards: [
        { key: "background", state: "running" },
        { key: "appearance", state: "running" },
        { key: "speech_pattern", state: "running" },
        { key: "world_setting", state: "running" },
        { key: "extra_rules", state: "running" },
        { key: "personality", state: "running" },
      ],
    }),
  });
  const pct = computeProgress(s);
  assert.ok(pct > 0);
  assert.ok(pct < 20, `expected honest startup progress, got ${pct}`);
});

test("computeProgress: profile fields advance by weighted completed work", () => {
  const running = workshopTaskReducer(init(), {
    type: "POLL_OK",
    envelope: envelope({
      shards: [
        { key: "background", state: "running" },
        { key: "appearance", state: "running", substage: "text" },
        { key: "speech_pattern", state: "running" },
        { key: "world_setting", state: "running" },
        { key: "extra_rules", state: "running" },
        { key: "personality", state: "running" },
      ],
    }),
  });
  const backgroundDone = workshopTaskReducer(init(), {
    type: "POLL_OK",
    envelope: envelope({
      shards: [
        { key: "background", state: "succeeded" },
        { key: "appearance", state: "running", substage: "text" },
        { key: "speech_pattern", state: "running" },
        { key: "world_setting", state: "running" },
        { key: "extra_rules", state: "running" },
        { key: "personality", state: "running" },
      ],
    }),
  });
  assert.ok(computeProgress(backgroundDone) - computeProgress(running) >= 10);
});

test("computeProgress: appearance substage receives real weighted credit", () => {
  const text = workshopTaskReducer(init(), {
    type: "POLL_OK",
    envelope: envelope({
      shards: [
        { key: "background", state: "pending" },
        { key: "appearance", state: "running", substage: "text" },
        { key: "speech_pattern", state: "pending" },
        { key: "world_setting", state: "pending" },
        { key: "extra_rules", state: "pending" },
        { key: "personality", state: "pending" },
      ],
    }),
  });
  const judge = workshopTaskReducer(init(), {
    type: "POLL_OK",
    envelope: envelope({
      shards: [
        { key: "background", state: "pending" },
        { key: "appearance", state: "running", substage: "judge" },
        { key: "speech_pattern", state: "pending" },
        { key: "world_setting", state: "pending" },
        { key: "extra_rules", state: "pending" },
        { key: "personality", state: "pending" },
      ],
    }),
  });
  assert.ok(computeProgress(judge) > computeProgress(text));
});

test("computeProgress: single-field regeneration does not count skipped fields as completed work", () => {
  const state = workshopTaskReducer(init(), {
    type: "POLL_OK",
    envelope: envelope({
      shards: [
        { key: "background", state: "skipped" },
        { key: "appearance", state: "running", substage: "text" },
        { key: "speech_pattern", state: "skipped" },
        { key: "world_setting", state: "skipped" },
        { key: "extra_rules", state: "skipped" },
        { key: "personality", state: "skipped" },
      ],
    }),
  });
  assert.ok(computeProgress(state) < 25, `pct=${computeProgress(state)}`);
});

test("computeProgress: all shards succeeded = 100%", () => {
  let s = init();
  s = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({
      shards: [
        { key: "background", state: "succeeded" },
        { key: "appearance", state: "succeeded" },
        { key: "speech_pattern", state: "succeeded" },
        { key: "world_setting", state: "succeeded" },
        { key: "extra_rules", state: "succeeded" },
        { key: "personality", state: "succeeded" },
      ],
    }),
  });
  assert.equal(computeProgress(s), 100);
});

test("computeProgress: failed shards still credit (graceful degrade vs 0%)", () => {
  let s = init();
  s = workshopTaskReducer(s, {
    type: "POLL_OK",
    envelope: envelope({
      shards: [
        { key: "background", state: "failed" },
        { key: "appearance", state: "succeeded" },
        { key: "speech_pattern", state: "succeeded" },
        { key: "world_setting", state: "succeeded" },
        { key: "extra_rules", state: "succeeded" },
        { key: "personality", state: "succeeded" },
      ],
    }),
  });
  // 6/6 terminal — 100% even with one failed. Phase 2 backfills placeholders.
  assert.equal(computeProgress(s), 100);
});
