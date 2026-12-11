import assert from "node:assert/strict";
import test from "node:test";
import { buildMemoryGraph, searchMemoryNodes } from "../../../../app/features/memory/memoryGraphModel.ts";
import { createMemoryGraphSimulation } from "../../../../app/features/memory/memoryGraphPhysics.ts";
import { footprintOverlap, layoutMemoryLabel, defaultGraphTypography } from "../../../../app/features/memory/memoryGraphGeometry.ts";
import { memoryTagLabel, isSystemMemoryTag, mergeMemoryTagEdits } from "../../../../app/features/memory/memoryTagPresentation.ts";
import { createProvenanceRequestGuard } from "../../../../app/features/memory/memoryProvenanceRequests.ts";

const records = Array.from({ length: 33 }, (_, index) => ({ id: index + 1, memory_type: "long_term",
  title: `相同前缀的隔离记忆标题，需要完整读到不同结尾：第${index + 1}条`, content: "隔离 fixture",
  source_memory_ids: index % 6 ? [index] : [], tags: ["possession", "unknown_tag", `资料组-${Math.floor(index / 6)}`], importance: 0.5 }));

test("long summaries reserve only the two displayed lines and remain searchable in full", () => {
  const summary = "两行之外的完整摘要仍然可以在预览和搜索中读取。".repeat(8);
  const layout = layoutMemoryLabel(summary, defaultGraphTypography, 180);
  assert.equal(layout.lines.length, 2);
  assert.ok(layout.lines[1].endsWith("…"));
  assert.ok(layout.width <= 180);
  assert.equal(layout.footprint.top + layout.footprint.bottom, layout.lineHeight * 2 + 12);
  const graph = buildMemoryGraph({ width: 1180, height: 600, longTerm: [{ ...records[0], summary }] });
  assert.equal(graph.nodes[0].label, summary);
  assert.ok(graph.nodes[0].layout.width <= 180);
});

for (const count of [7, 12, 33]) for (const width of [390, 800, 1180]) for (const scale of [1, 2]) test(`linked title footprints settle as a free cloud inside world bounds: ${count} nodes, ${width}, ${scale * 100}% text`, () => {
  const graph = buildMemoryGraph({ width, height: 600, longTerm: records.slice(0, count), typography: {
    fontSize: 14 * scale, fontFamily: "fixture", measure: text => Array.from(text).length * 14 * scale,
  } });
  const controller = createMemoryGraphSimulation({ graph, positions: {}, onTick() {} });
  controller.simulation.stop().tick(400);
  for (const a of graph.nodes) {
    const pos = controller.nodesById.get(a.id);
    const box = a.layout.footprint;
    assert.ok(pos.x - box.left >= graph.bounds.minX - 0.01);
    assert.ok(pos.x + box.right <= graph.bounds.maxX + 0.01);
    assert.ok(pos.y - box.top >= graph.bounds.minY - 0.01);
    assert.ok(pos.y + box.bottom <= graph.bounds.maxY + 0.01);
    for (const b of graph.nodes.filter(node => node.id > a.id)) {
      const next = controller.nodesById.get(b.id);
      const overlap = footprintOverlap({ ...box, x: pos.x, y: pos.y }, { ...b.layout.footprint, x: next.x, y: next.y }, 0);
      assert.ok(overlap.x <= 0.01 || overlap.y <= 0.01, `hit regions overlap: ${a.id}/${b.id}`);
    }
  }
  const settled = [...controller.nodesById.values()].map(({ x, y }) => ({ x, y }));
  controller.simulation.tick(20);
  [...controller.nodesById.values()].forEach((node, index) => assert.ok(Math.hypot(node.x - settled[index].x, node.y - settled[index].y) < 0.3));
});

test("a cooled 33-node cloud reheats after dragging and settles clear without keeping the released pin", () => {
  const graph = buildMemoryGraph({ width: 390, height: 600, longTerm: records, typography: {
    fontSize: 28, fontFamily: "fixture", measure: text => Array.from(text).length * 28,
  } });
  const controller = createMemoryGraphSimulation({ graph, positions: {}, onTick() {} });
  controller.simulation.stop().tick(400);
  const dragged = controller.nodesById.get(1);
  const box = graph.nodes[0].layout.footprint;
  dragged.fx = graph.bounds.maxX - box.right;
  dragged.fy = graph.center.y;
  controller.simulation.alpha(0.92).tick(40);
  assert.equal(dragged.x, dragged.fx);
  assert.equal(dragged.y, dragged.fy);
  const pinnedX = dragged.x;
  dragged.fx = null;
  dragged.fy = null;
  controller.simulation.alpha(0.92).tick(400);
  assert.ok(Math.abs(dragged.x - graph.center.x) < Math.abs(pinnedX - graph.center.x));
  for (const a of graph.nodes) for (const b of graph.nodes.filter(node => node.id > a.id)) {
    const overlap = footprintOverlap({ ...a.layout.footprint, ...controller.nodesById.get(a.id) },
      { ...b.layout.footprint, ...controller.nodesById.get(b.id) }, 0);
    assert.ok(overlap.x <= 0.01 || overlap.y <= 0.01, `released cloud overlaps: ${a.id}/${b.id}`);
  }
  const settled = [...controller.nodesById.values()].map(({ x, y }) => ({ x, y }));
  controller.simulation.tick(20);
  [...controller.nodesById.values()].forEach((node, index) => assert.ok(Math.hypot(node.x - settled[index].x, node.y - settled[index].y) < 0.3));
});

test("search keeps more than eight complete same-prefix titles and both translated/raw tags", () => {
  const graph = buildMemoryGraph({ width: 390, height: 600, longTerm: records.slice(0, 12) });
  assert.equal(searchMemoryNodes(graph.nodes, "相同前缀").length, 12);
  assert.equal(searchMemoryNodes(graph.nodes, "持有物品").length, 12);
  assert.equal(searchMemoryNodes(graph.nodes, "possession").length, 12);
  assert.equal(searchMemoryNodes(graph.nodes, "unknown_tag").length, 12);
  assert.equal(searchMemoryNodes(graph.nodes, "未识别标签").length, 0);
  assert.equal(searchMemoryNodes(graph.nodes, "第12条")[0].label, records[11].title);
});

test("adding a display translation does not promote a tag to a system classification", () => {
  assert.equal(memoryTagLabel("possession"), "持有物品");
  assert.equal(isSystemMemoryTag("possession"), false);
  assert.equal(memoryTagLabel("unknown_tag"), "unknown_tag");
  assert.equal(memoryTagLabel("自定义测试标签"), "自定义测试标签");
  assert.equal(isSystemMemoryTag("unknown_tag"), false);
  assert.deepEqual(mergeMemoryTagEdits(["workshop", "possession", "unknown_tag"], ["possession", "unknown_tag"]), ["workshop", "possession", "unknown_tag"]);
});

test("late provenance responses fail after scope, revision, close and newer request changes", () => {
  const guard = createProvenanceRequestGuard();
  let key = "account-a:role-1:world-1:revision-1";
  const pending = guard.begin(key, () => key);
  key = "account-b:role-1:world-1:revision-1";
  assert.equal(pending(), false);
  const revision = guard.begin(key, () => key);
  key += ":revision-2";
  assert.equal(revision(), false);
  const closed = guard.begin(key, () => key);
  guard.invalidate();
  assert.equal(closed(), false);
  const older = guard.begin(key, () => key);
  const newer = guard.begin(key, () => key);
  assert.equal(older(), false);
  assert.equal(newer(), true);
});
