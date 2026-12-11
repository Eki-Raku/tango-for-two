import assert from "node:assert/strict";
import test from "node:test";

import { BoundedEventIdSet } from "../../../app/sse/eventDedup.ts";

test("bounded event id cache evicts oldest entries", () => {
  const cache = new BoundedEventIdSet(2);
  cache.add("event-1");
  cache.add("event-2");
  cache.add("event-3");

  assert.equal(cache.has("event-1"), false);
  assert.equal(cache.has("event-2"), true);
  assert.equal(cache.has("event-3"), true);
  assert.equal(cache.size, 2);
});
