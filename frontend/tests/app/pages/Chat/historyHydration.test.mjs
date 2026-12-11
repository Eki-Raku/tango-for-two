import assert from "node:assert/strict";
import test from "node:test";

import { loadFreshHistoryUntilCurrent } from "../../../../app/pages/Chat/historyHydration.ts";

test("fresh chat hydration retries one superseded read while the view stays current", async () => {
  const outcomes = [
    { status: "superseded" },
    { status: "fresh_success", latestHistoryId: 42 },
  ];
  let attempts = 0;

  const result = await loadFreshHistoryUntilCurrent({
    load: async () => outcomes[attempts++],
    isCurrent: () => true,
  });

  assert.deepEqual(result, { status: "fresh_success", latestHistoryId: 42 });
  assert.equal(attempts, 2);
});

test("fresh chat hydration never retries a superseded read after view cleanup", async () => {
  let attempts = 0;

  const result = await loadFreshHistoryUntilCurrent({
    load: async () => {
      attempts += 1;
      return { status: "superseded" };
    },
    isCurrent: () => false,
  });

  assert.deepEqual(result, { status: "superseded" });
  assert.equal(attempts, 1);
});

test("fresh chat hydration bounds repeated scope churn", async () => {
  let attempts = 0;

  const result = await loadFreshHistoryUntilCurrent({
    load: async () => {
      attempts += 1;
      return { status: "superseded" };
    },
    isCurrent: () => true,
  });

  assert.deepEqual(result, { status: "superseded" });
  assert.equal(attempts, 2);
});
