import assert from "node:assert/strict";
import test from "node:test";

import { scheduleIdleTask } from "../../../app/lib/idle-task.ts";

test("scheduleIdleTask uses requestIdleCallback when the host supports it", () => {
  let scheduled;
  let cancelledId;
  const host = {
    requestIdleCallback(callback) {
      scheduled = callback;
      return 17;
    },
    cancelIdleCallback(id) {
      cancelledId = id;
    },
    setTimeout() {
      throw new Error("timeout fallback must not run");
    },
    clearTimeout() {
      throw new Error("timeout fallback must not run");
    },
  };
  let calls = 0;

  const cancel = scheduleIdleTask(() => {
    calls += 1;
  }, host);
  scheduled();
  cancel();

  assert.equal(calls, 1);
  assert.equal(cancelledId, 17);
});

test("scheduleIdleTask falls back to a cancellable timeout without idle callbacks", () => {
  let scheduled;
  let cancelledId;
  const host = {
    setTimeout(callback) {
      scheduled = callback;
      return 23;
    },
    clearTimeout(id) {
      cancelledId = id;
    },
  };
  let calls = 0;

  const cancel = scheduleIdleTask(() => {
    calls += 1;
  }, host);
  scheduled();
  cancel();

  assert.equal(calls, 1);
  assert.equal(cancelledId, 23);
});
