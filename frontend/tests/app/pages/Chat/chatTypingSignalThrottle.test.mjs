import assert from "node:assert/strict";
import test from "node:test";

import {
  TYPING_SIGNAL_INTERVAL_MS,
  createTypingSignalThrottle,
} from "../../../../app/pages/Chat/chatTypingSignalThrottle.ts";

test("typing signal throttle allows at most one POST per role within three seconds", () => {
  const throttle = createTypingSignalThrottle();
  assert.equal(TYPING_SIGNAL_INTERVAL_MS, 3000);

  assert.equal(throttle.tryAcquire(7, 0), true);
  assert.equal(throttle.tryAcquire(7, 1200), false);
  assert.equal(throttle.tryAcquire(7, 2999), false);
  assert.equal(throttle.tryAcquire(7, 3000), true);
  assert.equal(throttle.tryAcquire(7, 6000), true);
});

test("typing signal throttle counts each role separately and resets on demand", () => {
  const throttle = createTypingSignalThrottle();
  assert.equal(throttle.tryAcquire(7, 100), true);
  assert.equal(throttle.tryAcquire(8, 100), true);
  assert.equal(throttle.tryAcquire(7, 100), false);

  throttle.reset();
  assert.equal(throttle.tryAcquire(7, 100), true);
});
