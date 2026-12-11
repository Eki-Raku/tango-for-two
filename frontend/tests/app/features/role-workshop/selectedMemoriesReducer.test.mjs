import assert from "node:assert/strict";
import test from "node:test";

import {
  addManualMemory,
  deleteMemory,
  moveMemory,
  updateMemory,
} from "../../../../app/features/role-workshop/selectedMemoriesReducer.ts";

const candidate = {
  id: "candidate-1",
  display_title: "雨中的相遇",
  content: "她记得第一次在雨中遇见你。",
  kind: "memory",
  tags: ["相遇"],
  confidence: 0.8,
};

test("moveMemory cuts a wall candidate into the selected column", () => {
  const state = moveMemory({ candidates: [candidate], selectedIds: [] }, candidate.id);
  assert.deepEqual(state.selectedIds, [candidate.id]);
  assert.deepEqual(state.candidates, [candidate]);
});

test("moveMemory returns a selected candidate to the wall", () => {
  const state = moveMemory({ candidates: [candidate], selectedIds: [candidate.id] }, candidate.id);
  assert.deepEqual(state.selectedIds, []);
  assert.deepEqual(state.candidates, [candidate]);
});

test("updateMemory edits a candidate in place so the rewritten version survives moving back", () => {
  const state = updateMemory({ candidates: [candidate], selectedIds: [candidate.id] }, candidate.id, {
    display_title: "改写后的相遇",
    content: "这是用户手动修改后的长期记忆。",
  });
  assert.equal(state.candidates[0].display_title, "改写后的相遇");
  assert.equal(state.candidates[0].content, "这是用户手动修改后的长期记忆。");
  assert.equal(candidate.display_title, "雨中的相遇");
  assert.equal(candidate.content, "她记得第一次在雨中遇见你。");
});

test("addManualMemory appends a user-authored memory directly to the selected column", () => {
  const state = addManualMemory({ candidates: [], selectedIds: [] }, {
    id: "manual-1",
    display_title: "自己写的记忆",
    content: "这是用户手动补充的开局记忆。",
  });
  assert.deepEqual(state.candidates, [{
    id: "manual-1",
    display_title: "自己写的记忆",
    content: "这是用户手动补充的开局记忆。",
    kind: "memory",
    tags: [],
    confidence: 1,
  }]);
  assert.deepEqual(state.selectedIds, ["manual-1"]);
});

test("deleteMemory removes a memory from the pool and selected column", () => {
  const state = deleteMemory({ candidates: [candidate], selectedIds: [candidate.id] }, candidate.id);
  assert.deepEqual(state, { candidates: [], selectedIds: [] });
});
