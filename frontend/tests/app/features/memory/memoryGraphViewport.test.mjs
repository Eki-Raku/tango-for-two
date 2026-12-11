import assert from "node:assert/strict";
import test from "node:test";
import { wheelView, zoomViewAt } from "../../../../app/features/memory/memoryGraphViewport.ts";

const initial = { x: 20, y: -10, scale: 1.5 };
const point = { x: 240, y: 160 };

test("ordinary two-axis scrolling pans without zoom at every wheel unit", () => {
  for (const [deltaMode, unit] of [[0, 1], [1, 16], [2, 600]]) {
    assert.deepEqual(wheelView(initial, { deltaX: 2, deltaY: -3, deltaMode, ctrlKey: false }, point, { x: 1, y: 1 }, 600), {
      x: 20 - 2 * unit, y: -10 + 3 * unit, scale: 1.5,
    });
  }
});

test("pinch/Ctrl-wheel keeps the world point under the cursor fixed", () => {
  const next = wheelView(initial, { deltaX: 0, deltaY: -15, deltaMode: 0, ctrlKey: true }, point, { x: 1, y: 1 }, 600);
  assert.ok(next.scale > initial.scale);
  for (const axis of ["x", "y"]) assert.ok(Math.abs((point[axis] - next[axis]) / next.scale - (point[axis] - initial[axis]) / initial.scale) < 1e-9);
});

test("zoom limits preserve the anchor and viewport scaling preserves pan distance", () => {
  assert.equal(zoomViewAt(initial, point, 100).scale, 2.8);
  assert.equal(zoomViewAt(initial, point, 0).scale, 0.45);
  assert.deepEqual(wheelView(initial, { deltaX: 10, deltaY: 20, deltaMode: 0, ctrlKey: false }, point, { x: 0.5, y: 2 }, 600), { x: 15, y: -50, scale: 1.5 });
});
