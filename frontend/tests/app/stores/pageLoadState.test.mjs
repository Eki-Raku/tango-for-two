import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";

const moduleUrl = new URL("../../../app/stores/pageLoadState.ts", import.meta.url);

async function loadModel() {
  assert.equal(existsSync(moduleUrl), true, "pageLoadState.ts must exist");
  return import(moduleUrl.href);
}

test("first request enters initial loading", async () => {
  const { resolvePageLoadStart } = await loadModel();
  assert.deepEqual(resolvePageLoadStart(null, 7), {
    loading: true,
    refreshing: false,
    clearExisting: true,
  });
});

test("same loaded role refreshes without replacing content", async () => {
  const { resolvePageLoadStart } = await loadModel();
  assert.deepEqual(resolvePageLoadStart(7, 7), {
    loading: false,
    refreshing: true,
    clearExisting: false,
  });
});

test("switching roles clears stale content and enters initial loading", async () => {
  const { resolvePageLoadStart } = await loadModel();
  assert.deepEqual(resolvePageLoadStart(7, 8), {
    loading: true,
    refreshing: false,
    clearExisting: true,
  });
});
