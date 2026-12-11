import assert from "node:assert/strict";
import test from "node:test";

import { computeCassetteTickPercent } from "../../../../app/components/usage/cassetteMeterScale.ts";

test("CassetteDeckMeter rounds any positive usage ratio up to full 5% ruler ticks", () => {
  assert.equal(computeCassetteTickPercent(0), 0);
  assert.equal(computeCassetteTickPercent(-5), 0);
  assert.equal(computeCassetteTickPercent(Number.NaN), 0);
  // Even 0.01 credit (<0.01% of grant -> 0.001) lights up 1 full ruler tick (5%)
  assert.equal(computeCassetteTickPercent(0.001), 5);
  assert.equal(computeCassetteTickPercent(0.04), 5);
  assert.equal(computeCassetteTickPercent(5), 5);
  assert.equal(computeCassetteTickPercent(5.01), 10);
  assert.equal(computeCassetteTickPercent(25), 25);
  assert.equal(computeCassetteTickPercent(95.1), 100);
  assert.equal(computeCassetteTickPercent(135), 100);
});

test("every interval between adjacent tick marks maps to its upper tick", () => {
  const bits = new DataView(new ArrayBuffer(8));
  function adjacent(value, direction) {
    bits.setFloat64(0, value);
    bits.setBigUint64(0, bits.getBigUint64(0) + direction);
    return bits.getFloat64(0);
  }
  for (let upper = 5; upper <= 100; upper += 5) {
    const lower = upper - 5;
    for (const value of [adjacent(lower, 1n), adjacent(upper, -1n), upper]) {
      assert.equal(computeCassetteTickPercent(value), upper, String(value));
    }
    for (let subdivision = 1; subdivision < 256; subdivision++) {
      const value = lower + 5 * subdivision / 256;
      assert.equal(computeCassetteTickPercent(value), upper, String(value));
    }
  }
});
