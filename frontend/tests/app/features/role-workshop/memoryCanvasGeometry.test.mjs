import assert from "node:assert/strict";
import test from "node:test";

import {
  CAMERA_MAX_SCALE,
  CAMERA_MIN_SCALE,
  ORIGIN_CAMERA,
  farTitleScale,
  formatCameraHud,
  isFarView,
  layoutReadingGrid,
  memoryCardNo,
  recenterStep,
  rectsOverlap,
  zoomAt,
} from "../../../../app/features/role-workshop/stages/memoryCanvasGeometry.ts";

test("zoom keeps the anchored world point fixed and clamps the scale", () => {
  const camera = { x: 40, y: -20, s: 1 };
  const next = zoomAt(camera, 100, 50, 1.5);
  const worldBefore = { x: (100 - camera.x) / camera.s, y: (50 - camera.y) / camera.s };
  const worldAfter = { x: (100 - next.x) / next.s, y: (50 - next.y) / next.s };
  assert.ok(Math.abs(worldBefore.x - worldAfter.x) < 1e-9 && Math.abs(worldBefore.y - worldAfter.y) < 1e-9);
  assert.equal(zoomAt(camera, 0, 0, 10).s, CAMERA_MAX_SCALE);
  assert.equal(zoomAt(camera, 0, 0, 0.01).s, CAMERA_MIN_SCALE);
});

test("far view starts below 60% and caps the inverse title scale at 1.8 (G-V6)", () => {
  assert.equal(isFarView({ x: 0, y: 0, s: 0.6 }), false);
  assert.equal(isFarView({ x: 0, y: 0, s: 0.59 }), true);
  assert.equal(farTitleScale({ x: 0, y: 0, s: 1 }), 1);
  assert.ok(Math.abs(farTitleScale({ x: 0, y: 0, s: 0.58 }) - 1 / 0.58) < 1e-9);
  assert.equal(farTitleScale({ x: 0, y: 0, s: 0.5 }), 1.8);
  assert.equal(farTitleScale({ x: 0, y: 0, s: 0.4 }), 1.8);
});

test("HUD shows the world point under the viewport centre and recenter eases home (G-V4)", () => {
  assert.equal(formatCameraHud(ORIGIN_CAMERA), "X +0000 · Y +0000 · 100%");
  assert.equal(formatCameraHud({ x: 120, y: -60, s: 0.5 }), "X -0240 · Y +0120 · 50%");
  const from = { x: 300, y: -200, s: 0.5 };
  assert.deepEqual(recenterStep(from, 0), from);
  assert.deepEqual(recenterStep(from, 1), ORIGIN_CAMERA);
  assert.equal(memoryCardNo(0), "MEM-001");
  assert.equal(memoryCardNo(41), "MEM-042");
});

test("reading layout is compact, readable and append-stable across viewport widths", () => {
  for (const width of [288, 500, 850, 1200]) {
    const w = Math.min(260, width - 32);
    const sizes = Array.from({ length: 24 }, (_, i) => ({ w, h: 200 + i % 3 * 20 }));
    const rects = layoutReadingGrid(sizes, width, 540);
    assert.equal(rects[0].x, -width / 2 + 16);
    assert.equal(rects[0].y, -270 + 16);
    assert.deepEqual(layoutReadingGrid(sizes.slice(0, 5), width, 540), rects.slice(0, 5));
    for (let i = 0; i < rects.length; i++) {
      assert.ok(rects[i].x + rects[i].w <= width / 2 - 16);
      for (let j = i + 1; j < rects.length; j++) assert.equal(rectsOverlap(rects[i], rects[j]), false);
    }
  }
});
