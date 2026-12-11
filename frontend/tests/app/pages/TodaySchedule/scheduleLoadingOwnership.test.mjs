import assert from "node:assert/strict";
import test from "node:test";

import { LatestScheduleLoadingOwner } from "../../../../app/pages/TodaySchedule/scheduleRequestOwnership.ts";

test("a focus refresh inherits and clears loading after aborting the initial request", () => {
  const loadingOwner = new LatestScheduleLoadingOwner();
  const initial = new AbortController();
  const focusRefresh = new AbortController();

  assert.equal(loadingOwner.begin(initial, true), true);
  initial.abort();
  assert.equal(loadingOwner.begin(focusRefresh, false), false);

  assert.equal(loadingOwner.finish(initial), false, "the superseded request no longer owns cleanup");
  assert.equal(loadingOwner.finish(focusRefresh), true, "the latest request must clear inherited loading");
  assert.equal(loadingOwner.isLoading, false);
});

test("a background refresh without an initial spinner does not invent loading cleanup", () => {
  const loadingOwner = new LatestScheduleLoadingOwner();
  const refresh = new AbortController();

  assert.equal(loadingOwner.begin(refresh, false), false);
  assert.equal(loadingOwner.finish(refresh), false);
  assert.equal(loadingOwner.isLoading, false);
});
