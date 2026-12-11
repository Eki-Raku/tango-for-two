import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readAppCssSource } from "../../../helpers/appCssSourceForTests.mjs";

const root = new URL("../../../..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

test("Step 2 removes the extra mobile disclosure and keeps direct edit", () => {
  const profile = read("app/features/role-workshop/stages/Step2Profile.tsx");
  const card = read("app/features/role-workshop/stages/Step2FieldCard.tsx");

  assert.doesNotMatch(profile, /expandedField|onToggleMobile/);
  assert.doesNotMatch(card, /mobileExpanded|workshop-field-mobile-toggle/);
  assert.match(card, /<Textarea/);
  assert.match(card, /value=\{value\}/);
  assert.doesNotMatch(card, /ThemedDialog|summary/);
  assert.match(card, /重新生成/);
});

test("Step 3 keeps mobile deck/list selector and confirmation beneath it on narrow screens", () => {
  const step3 = read("app/features/role-workshop/stages/Step3Memory.tsx");
  const wall = read("app/features/role-workshop/stages/Step3MemoryWall.tsx");
  const css = readAppCssSource();
  assert.match(step3, /<Step3MemoryWall/);
  assert.match(step3, /<Step3RightRail/);
  assert.doesNotMatch(step3, /Step3SelectedColumn|MOBILE_WORKSPACES|role="tabpanel"/);
  assert.match(wall, /data-mobile-view=/);
  assert.match(css, /\.workshop-step3\s*\{\s*display:\s*flex;\s*flex-direction:\s*column/);
  assert.match(css, /@media \(max-width: 639px\)[\s\S]*\.workshop-memory-canvas\[data-layout="canvas"\] \.workshop-memory-canvas-viewport\s*\{\s*height:/);
  assert.match(css, /\.workshop-memory-canvas\[data-layout="list"\]\[data-mobile-view="deck"\]/);
});
