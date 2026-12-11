import assert from "node:assert/strict";
import test from "node:test";

import {
  addTag,
  isAddBlocked,
  removeTag,
} from "../../../../app/features/role-workshop/seedTagsReducer.ts";

test("addTag appends a trimmed tag", () => {
  const out = addTag(["A", "B"], " C ");
  assert.deepEqual(out.tags, ["A", "B", "C"]);
  assert.equal(out.flashIndex, null);
});

test("addTag rejects empty after trim", () => {
  const out = addTag(["A"], "   ");
  assert.deepEqual(out.tags, ["A"]);
  assert.equal(out.invalid, "EMPTY");
});

test("addTag flashes existing duplicate index", () => {
  const out = addTag(["A", "B", "C"], "B");
  assert.deepEqual(out.tags, ["A", "B", "C"]);
  assert.equal(out.flashIndex, 1);
  assert.equal(out.invalid, "DUPLICATE");
});

test("addTag rejects above MAX_SEED_TAGS", () => {
  const ten = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
  const out = addTag(ten, "k");
  assert.deepEqual(out.tags, ten);
  assert.equal(out.invalid, "OVER_LIMIT");
});

test("removeTag drops the index", () => {
  assert.deepEqual(removeTag(["A", "B", "C"], 1), ["A", "C"]);
});

test("isAddBlocked is true at the limit", () => {
  const ten = Array.from({ length: 10 }, (_, i) => `t${i}`);
  assert.equal(isAddBlocked(ten), true);
});

test("addTag rejects an overlength tag but accepts the length limit after trimming", () => {
  const existing = ["A", "B"];
  assert.equal(addTag(existing, "x".repeat(20)).invalid, "TOO_LONG");
  assert.deepEqual(addTag(existing, " 123456789012 ").tags, ["A", "B", "123456789012"]);
});
