import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../../../../app/features/role-workshop/stages/Step3MemoryWall.tsx", import.meta.url), "utf8");

test("memory cards stay in place when selected and expose inline actions", () => {
  assert.match(source, /visibleCandidates\.map\(\(candidate,\s*index\)/);
  assert.match(source, /data-selected=\{selected\}/);
  assert.match(source, /aria-pressed=\{selected\}/);
  assert.match(source, /editing \? editorFields\(\)/);
  assert.match(source, /onEdit\(editor\.id, value\)/);
  assert.match(source, /onDelete\(candidate\.id\)/);
  assert.doesNotMatch(source, /filter\(\(candidate\) => !selectedIds/);
});

const cameraSource = readFileSync(new URL("../../../../app/features/role-workshop/stages/useMemoryCamera.ts", import.meta.url), "utf8");

test("canvas pans with a transform camera instead of scrolling (G-V1, G-V3, G-V4)", () => {
  assert.doesNotMatch(cameraSource, /scrollLeft|scrollTop|scrollIntoView|scrollTo\(/);
  assert.match(source, /transform: `translate\(\$\{camera\.x\}px, \$\{camera\.y\}px\) scale\(\$\{camera\.s\}\)`/);
  assert.match(source, /layoutReadingGrid\(/);
  assert.match(source, /workshop-memory-origin/);
  assert.match(source, /formatCameraHud\(camera\)/);
  assert.match(source, /回到中心/);
  assert.match(source, /memoryCardNo\(index\)/);
  assert.match(source, /is-far/);
  assert.match(cameraSource, /CAMERA_DRAG_SLOP_MOUSE/);
  assert.match(cameraSource, /suppressClickRef\.current = true/);
  assert.match(cameraSource, /event\.key === "c" \|\| event\.key === "C"/);
  assert.match(cameraSource, /passive: false/);
});

test("canvas supports blank right click and a visible add button", () => {
  assert.match(source, /onContextMenu=\{addAtContext\}/);
  assert.match(source, /closest\("\.workshop-memory-card"\)/);
  assert.match(source, /手工新增/);
  assert.match(source, /tabIndex=\{listLayout \? undefined : 0\}/);
});

// 桌面工具栏只定位生成卡，由画布卡片触发生成；移动端工具栏直出内联生成操作。
test("desktop toolbar locates the card while mobile list toolbar renders inline generate triggers", () => {
  const toolbar = source.slice(source.indexOf('<div className="workshop-memory-canvas-toolbar"'), source.indexOf('<div ref={viewportRef}'));
  assert.match(toolbar, /!listLayout && onGenerate[\s\S]*去生成卡/);
  assert.match(toolbar, /focusRect\(rects.generate\)/);
  assert.match(toolbar, /listLayout && onGenerate/);
  assert.match(source.slice(source.indexOf('data-generate-card onFocusCapture')), /onClick=\{onGenerate\}/);
});

test("create action stays outside the desktop settings scroller; portrait uses normal flow", () => {
  const rail = readFileSync(new URL("../../../../app/features/role-workshop/stages/Step3RightRail.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../../../../app/styles/components-workshop-parts/initial-memory-canvas.css", import.meta.url), "utf8");
  assert.match(rail, /workshop-step3-right-scroll/);
  assert.match(rail, /<\/div>\s*<\/div>\s*<div className="workshop-right-rail-block workshop-step3-create"/);
  assert.match(rail, /一旦开启允许，创建后将不可关闭/);
  assert.match(rail, /workshop-intimate-choice-alert/);
  const desktop = css.slice(css.indexOf("@media (orientation: landscape)"), css.indexOf(".workshop-memory-canvas-coord { display: none; }", css.indexOf("@media (orientation: landscape)")));
  assert.match(desktop, /workshop-step3-right-scroll[^}]*overflow-y: auto/);
  assert.doesNotMatch(css, /workshop-step3-create[^}]*position:\s*(?:fixed|sticky|absolute)/);
});
