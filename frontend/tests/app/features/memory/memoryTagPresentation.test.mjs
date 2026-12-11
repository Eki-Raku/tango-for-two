import assert from "node:assert/strict";
import test from "node:test";
import { memoryTagLabel, mergeMemoryTagEdits, isSystemMemoryTag } from "../../../../app/features/memory/memoryTagPresentation.ts";
import { buildMemoryGraph, searchMemoryNodes } from "../../../../app/features/memory/memoryGraphModel.ts";

test("generated identity tags have a Chinese label; other custom tags preserve their text", () => {
  assert.deepEqual(["workshop", "trait", "world", "memory"].map(memoryTagLabel), ["初始设定", "特质", "世界背景", "经历"]);
  assert.equal(memoryTagLabel("合成自定义"), "合成自定义");
  assert.equal(memoryTagLabel("identity"), "身份信息");
  assert.equal(isSystemMemoryTag("identity"), false);
  for (const custom of ["unknown_tag", "constructor", "Workshop", "D&D"]) assert.equal(memoryTagLabel(custom), custom);
  assert.deepEqual(mergeMemoryTagEdits(["workshop", "identity"], ["收藏偏好"]), ["workshop", "收藏偏好"]);
});

test("display label searches preserve raw records and graph connections", () => {
  const record = { id: 1, memory_type: "long_term", title: "合成测试", content: "独立材料", tags: ["workshop", "trait", "identity", "合成关联"], importance: 0.5 };
  const original = structuredClone(record);
  const graph = buildMemoryGraph({ longTerm: [record, { ...record, id: 2 }], shortTerm: [], width: 800, height: 600 });
  assert.deepEqual(searchMemoryNodes(graph.nodes, "初始设定").map(node => node.id), [1, 2]);
  assert.deepEqual(searchMemoryNodes(graph.nodes, "特质").map(node => node.id), [1, 2]);
  assert.deepEqual(searchMemoryNodes(graph.nodes, "workshop").map(node => node.id), [1, 2]);
  assert.deepEqual(searchMemoryNodes(graph.nodes, "identity").map(node => node.id), [1, 2]);
  assert.deepEqual(searchMemoryNodes(graph.nodes, "身份信息").map(node => node.id), [1, 2]);
  assert.deepEqual(record, original);
  assert.deepEqual(graph.nodes[0].tags, original.tags);
  assert.ok(graph.edges.some(edge => edge.tags.includes("合成关联")));
});

test("correction keeps existing system classifications and only edits custom tags", () => {
  assert.deepEqual(mergeMemoryTagEdits(["workshop", "trait", "原自定义"], ["新自定义", "新自定义"]), ["workshop", "trait", "新自定义"]);
  assert.deepEqual(mergeMemoryTagEdits(["workshop", "world", "life"], []), ["workshop", "world", "life"]);
});

test("known conversation and experience labels are localized without changing stored tags or edit eligibility", () => {
  assert.deepEqual(["dialogue_event", "experience", "shared_history", "future_type"].map(memoryTagLabel), ["对话事件", "经历", "共同经历", "future_type"]);
  for (const tag of ["dialogue_event", "experience"]) assert.equal(isSystemMemoryTag(tag), false);
  const record = { id: 3, memory_type: "short_term", title: "合成回应", content: "合成材料", tags: ["dialogue_event", "experience"], importance: 0.5 };
  const original = structuredClone(record);
  const graph = buildMemoryGraph({ longTerm: [], shortTerm: [record], width: 800, height: 600 });
  assert.deepEqual(searchMemoryNodes(graph.nodes, "对话事件").map(node => node.id), [3]);
  assert.deepEqual(searchMemoryNodes(graph.nodes, "经历").map(node => node.id), [3]);
  assert.deepEqual(searchMemoryNodes(graph.nodes, "dialogue_event").map(node => node.id), [3]);
  assert.deepEqual(record, original);
});
