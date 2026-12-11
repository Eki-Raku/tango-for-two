import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { readAppCssSource } from "../../../helpers/appCssSourceForTests.mjs";

const css = readAppCssSource();

test("workshop steps retain sticky navigation with full touch targets", () => {
  assert.match(css, /--workshop-progressbar-height:\s*56px/);
  assert.match(css, /\.workshop-progressbar\s*{[\s\S]*position:\s*sticky/);
  assert.match(css, /\.workshop-progressbar-dot\[data-slot="button"\]\s*{[^}]*min-width:\s*44px/);
  assert.doesNotMatch(css, /\.workshop-progressbar-dot\s*{[^}]*12px\s*!important/);
});

test("mobile progress navigation removes separators instead of shrinking touch targets", () => {
  assert.match(css, /@media \(max-width: 639px\)[\s\S]*\.workshop-progressbar-line { display: none/);
  assert.match(css, /@media \(max-width: 639px\)[\s\S]*--workshop-progressbar-height:\s*46px/);
  assert.doesNotMatch(css, /\.workshop-progressbar-number\s*{[^}]*display:\s*none/);
});

test("step2 focuses on one card per subpage with a single non-wrapping pager", () => {
  assert.match(css, /\.workshop-step2-list\s*{[\s\S]*max-width:\s*56rem/);
  assert.doesNotMatch(css, /\.workshop-step2-subnav\s*{/);
  assert.match(css, /\.workshop-step2-pager\s*{[\s\S]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto\s+minmax\(0,\s*1fr\)/);
  assert.match(css, /\.workshop-step2-pager-meta\s*{[\s\S]*white-space:\s*nowrap/);
});

test("step3 has one clipped camera canvas and warnings above it (G-V1)", () => {
  assert.match(css, /\.workshop-step3\s*{\s*display:\s*flex;\s*flex-direction:\s*column/);
  assert.match(css, /\.workshop-memory-canvas-viewport\s*{[^}]*overflow:\s*hidden/);
  assert.match(css, /\.workshop-memory-canvas-viewport\s*{[^}]*touch-action:\s*pan-y/);
  assert.match(css, /\.workshop-memory-canvas-world\s*{[^}]*transform-origin:\s*0 0/);
  assert.doesNotMatch(css, /\.workshop-memory-wall\s*{/);
  assert.doesNotMatch(css, /\.workshop-step3-selected-pane/);
});

test("step3 grows with content instead of reserving a full viewport", () => {
  assert.doesNotMatch(css, /\.workshop-step3\s*{[^}]*100dvh/);
  assert.doesNotMatch(css, /\.workshop-step3\s*{[^}]*\n\s*height:/);
});

test("seed tag capsule stays compact despite button and input primitives", () => {
  assert.match(css, /\.workshop-seed-tag\s*{[\s\S]*border-radius:\s*var\(--t2-radius\)/);
  assert.match(css, /\.workshop-seed-tag\s*{[\s\S]*font-size:\s*0\.68rem/);
  assert.match(css, /\.workshop-seed-tag\s*{[\s\S]*min-height:\s*1\.55rem/);
  assert.match(css, /\.workshop-seed-tag-x\s*{[\s\S]*width:\s*14px\s*!important/);
  assert.match(css, /\.workshop-seed-tag-x\s*{[\s\S]*height:\s*14px\s*!important/);
  assert.match(css, /\.workshop-seed-tag-input\s*{[\s\S]*border:\s*1px dashed/);
  assert.match(css, /\.workshop-seed-tag-input input\s*{[\s\S]*height:\s*1\.2rem\s*!important/);
});

test("memory candidate cards wrap text and render compact tag capsules", () => {
  assert.match(css, /\.workshop-memory-card\s*{[^}]*display:\s*flex/);
  assert.match(css, /\.workshop-memory-card\s*{[^}]*flex-direction:\s*column/);
  assert.match(css, /\.workshop-memory-card\s*{[^}]*border-radius:\s*4px/);
  assert.doesNotMatch(css, /\.workshop-memory-card\s*{[^}]*clip-path:\s*polygon/);
  assert.doesNotMatch(css, /\.workshop-memory-card[^{]*{[^}]*border-left/);
  assert.match(css, /\.workshop-memory-card-select\s*{[^}]*white-space:\s*normal\s*!important/);
  assert.match(css, /\.workshop-memory-card-body\s*{[\s\S]*overflow-wrap:\s*anywhere/);
  assert.match(css, /\.workshop-memory-card-tags\s*{[\s\S]*display:\s*flex/);
  assert.match(css, /\.workshop-memory-card-tag\s*{[\s\S]*font-size:\s*0\.66rem/);
});

test("selected marker and inline editor remain inside the original card", () => {
  assert.match(css, /\.workshop-memory-card\[data-selected="true"\]/);
  assert.match(css, /\.workshop-memory-card-marker\[data-selected="true"\]/);
  assert.match(css, /\.workshop-memory-card\[data-selected="true"\]::after\s*{[^}]*background:\s*var\(--t2-accent\)/);
  assert.match(css, /\.is-far \.workshop-memory-card-title\s*{[^}]*var\(--inv/);
  assert.match(css, /\.workshop-memory-editor textarea\s*{[^}]*min-height:\s*8rem/);
  assert.doesNotMatch(css, /\.workshop-step3-selected-row/);
});

test("step3 AI avatar choice is a compact two-option control", () => {
  assert.match(css, /\.workshop-avatar-choice\s*{[\s\S]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /\.workshop-avatar-choice-option\s*{[\s\S]*border-radius:\s*var\(--t2-radius\)\s*!important/);
  assert.match(css, /\.workshop-avatar-choice-option\s*{[\s\S]*height:\s*2rem\s*!important/);
  assert.match(css, /\.workshop-avatar-choice-option\.is-selected\s*{[\s\S]*background:\s*var\(--foreground\)\s*!important/);
});

test("legacy CollectingOverlay rules are removed (Commit 16)", () => {
  assert.doesNotMatch(css, /\.workshop-collecting-overlay/);
  assert.doesNotMatch(css, /\.workshop-collecting-spinner/);
  assert.doesNotMatch(css, /\.workshop-collecting-copy/);
});

test("progress overlay covers viewport with the t2 scrim, not a blur (G-X1)", () => {
  assert.match(css, /\.workshop-progress-overlay\s*{[\s\S]*position:\s*fixed/);
  assert.match(css, /\.workshop-progress-overlay\s*{[\s\S]*?background:\s*var\(--t2-scrim\)/);
  assert.doesNotMatch(css, /backdrop-filter/);
});

test("progress card has accent-strong fill bar with token radius (G-X1)", () => {
  assert.match(css, /\.workshop-progress-bar-fill\s*{[\s\S]*background:\s*var\(--accent-strong\)/);
  assert.match(css, /\.workshop-progress-bar\s*{[\s\S]*border-radius:\s*var\(--t2-radius\)/);
});

test("progress shard states (running/succeeded/failed/skipped) all have rules", () => {
  for (const state of ["running", "succeeded", "failed", "skipped"]) {
    assert.match(
      css,
      new RegExp(`\\.workshop-progress-shard\\.is-${state}`),
      `missing rule for is-${state}`,
    );
  }
});

test("role card just-created ring/glow class is defined", () => {
  assert.match(css, /\.role-card\.is-just-created/);
});

test("legacy compact-header rules are removed", () => {
  assert.doesNotMatch(css, /\.workshop-compact-header/);
  assert.doesNotMatch(css, /\.workshop-selecting-grid/);
});
