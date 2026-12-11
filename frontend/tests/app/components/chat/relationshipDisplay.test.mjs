import assert from "node:assert/strict";
import test from "node:test";
import { describeRelationshipFeelings, relationshipPreferencesPath } from "../../../../app/components/chat/relationshipDisplay.ts";

test("feelings are words only and follow backend directions", () => {
  const rows = describeRelationshipFeelings({ valence: 0.1, trust: 0.35, distance: 0.65 });
  assert.deepEqual(rows.map(r => [r.label, r.text]), [["心情", "平静"], ["对你", "开始愿意相信你"], ["相处", "还有点拘谨"]]);
  assert.ok(rows.every(r => !/\d/.test(r.text)));
});

test("distance is not inverted and extremes map to the outer phrases", () => {
  const close = describeRelationshipFeelings({ valence: 0.9, trust: 0.9, distance: 0.1 });
  assert.deepEqual(close.map(r => r.text), ["很好", "毫无保留地信任你", "很亲近"]);
  const far = describeRelationshipFeelings({ valence: -0.8, trust: 0.1, distance: 0.9 });
  assert.deepEqual(far.map(r => r.text), ["很低落", "还在观察你", "保持着距离"]);
});

test("missing or invalid values drop their row instead of inventing a feeling", () => {
  const rows = describeRelationshipFeelings({ valence: Number.NaN, trust: undefined, distance: 0.3 });
  assert.deepEqual(rows.map(r => r.key), ["distance"]);
});

test("preferences links retain the selected role and open the existing panel", () => {
  assert.equal(relationshipPreferencesPath(42), "/capabilities/42?panel=preferences");
});
