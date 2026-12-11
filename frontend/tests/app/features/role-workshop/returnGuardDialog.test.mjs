import assert from "node:assert/strict";
import test from "node:test";

import {
  computeProfileHash,
  computeQueryHash,
} from "../../../../app/features/role-workshop/hashUtils.ts";

test("computeQueryHash is deterministic", () => {
  const a = computeQueryHash({ name: "丛雨", sourceWork: "千恋", immersion: true });
  const b = computeQueryHash({ name: "丛雨", sourceWork: "千恋", immersion: true });
  assert.equal(a, b);
});

test("computeQueryHash differs on immersion change", () => {
  const a = computeQueryHash({ name: "丛雨", sourceWork: "千恋", immersion: true });
  const b = computeQueryHash({ name: "丛雨", sourceWork: "千恋", immersion: false });
  assert.notEqual(a, b);
});

test("computeProfileHash differs on a single field change", () => {
  const a = computeProfileHash({ background: "X", appearance: "A", speech_pattern: "B", world_setting: "C", extra_rules: "D" });
  const b = computeProfileHash({ background: "Y", appearance: "A", speech_pattern: "B", world_setting: "C", extra_rules: "D" });
  assert.notEqual(a, b);
});
