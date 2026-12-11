import assert from "node:assert/strict";
import test from "node:test";
import { clampMemoryPreview, placeMemoryPreview } from "../../../../app/features/memory/memoryGraphPreviewPosition.ts";

const stage = { width: 1000, height: 600 };
const card = { width: 320, height: 220 };

test("preview placement and drag stay above the graph controls", () => {
  const viewport = { width: 390, height: 827 };
  const preview = { width: 352, height: 267 };
  const bottom = 570;
  for (const anchor of [
    placeMemoryPreview(1, { x: 190, y: 700 }, viewport, preview, bottom),
    clampMemoryPreview({ memoryId: 1, x: 10, y: 95 }, viewport, preview, bottom),
  ]) {
    assert.ok(anchor.y * viewport.height / 100 + preview.height <= bottom);
    assert.ok(anchor.y * viewport.height / 100 >= 12);
  }
});

test("preview initially sits beside the selected node instead of replacing the canvas", () => {
  const anchor = placeMemoryPreview(7, { x: 300, y: 200 }, stage, card);
  assert.equal(anchor.memoryId, 7);
  assert.ok(anchor.x * stage.width / 100 > 300);
  assert.ok(anchor.x * stage.width / 100 + card.width < stage.width);
  assert.ok(anchor.y * stage.height / 100 < 200);
});

test("a node near the right edge receives a left-side preview without leaving the canvas", () => {
  const anchor = placeMemoryPreview(8, { x: 970, y: 580 }, stage, card);
  const x = anchor.x * stage.width / 100, y = anchor.y * stage.height / 100;
  assert.ok(x + card.width < 970);
  assert.ok(y >= 12 && y + card.height <= stage.height - 12);
});

test("dragging far outside the stage clamps the whole preview, not just its title", () => {
  const anchor = clampMemoryPreview({ memoryId: 9, x: 200, y: -100 }, stage, card);
  assert.equal(anchor.x * stage.width / 100, stage.width - card.width - 12);
  assert.equal(anchor.y * stage.height / 100, 12);
});

test("stored screen percentages survive later graph motion and clamp after a narrow resize", () => {
  const snapshot = { memoryId: 10, x: 30, y: 20 };
  assert.deepEqual(clampMemoryPreview(snapshot, stage, card), snapshot);
  const narrow = { width: 350, height: 420 };
  const moved = clampMemoryPreview(snapshot, narrow, card);
  assert.ok(moved.x * narrow.width / 100 + card.width <= narrow.width - 12);
  assert.equal(moved.y, snapshot.y);
  assert.deepEqual(snapshot, { memoryId: 10, x: 30, y: 20 });
});
