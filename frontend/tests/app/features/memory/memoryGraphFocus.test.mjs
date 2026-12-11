import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { resolveMemoryGraphFocusTarget } from "../../../../app/features/memory/useMemoryGraphFocus.ts";

const viewSource = readFileSync(new URL("../../../../app/features/memory/MemoryDetailSheet.tsx", import.meta.url), "utf8");
const initial = { selectedId: null, editing: false, visible: false };

test("memory graph focus follows detail, edit, and return transitions", () => {
  assert.deepEqual(resolveMemoryGraphFocusTarget(initial, { selectedId: 7, editing: false, visible: true }), { kind: "close-detail" });
  assert.deepEqual(resolveMemoryGraphFocusTarget({ selectedId: 7, editing: false, visible: true }, { selectedId: 7, editing: true, visible: true }), { kind: "title" });
  assert.deepEqual(resolveMemoryGraphFocusTarget({ selectedId: 7, editing: true, visible: true }, { selectedId: 7, editing: false, visible: true }), { kind: "edit-trigger" });
  assert.deepEqual(resolveMemoryGraphFocusTarget({ selectedId: 7, editing: false, visible: true }, { selectedId: null, editing: false, visible: false }), { kind: "node", id: 7 });
  assert.equal(resolveMemoryGraphFocusTarget({ selectedId: 7, editing: false, visible: false }, { selectedId: 7, editing: false, visible: false }), null);
});

test("memory canvas connects focus restoration and its edit return target", () => {
  assert.match(viewSource, /useMemoryGraphFocus\(/);
  assert.match(viewSource, /data-memory-edit-trigger/);
});
