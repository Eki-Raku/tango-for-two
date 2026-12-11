import assert from "node:assert/strict";
import test from "node:test";

import { buildMemoryGraph } from "../../../../app/features/memory/memoryGraphModel.ts";
import { createMemoryGraphSimulation } from "../../../../app/features/memory/memoryGraphPhysics.ts";

const baseRecord = {
  memory_type: "long_term",
  title: "测试记忆",
  summary: "测试摘要",
  content: "测试内容",
  tags: [],
  topics: [],
  importance: 0.5,
};

const makeController = (graph, onTick) => {
  let positions = Object.fromEntries(graph.nodes.map((node) => [node.id, { x: node.x, y: node.y }]));
  const controller = createMemoryGraphSimulation({
    graph,
    positions,
    onTick: onTick || ((next) => { positions = next; }),
  });
  return { controller, positions: () => positions };
};

test("drag energy propagates through links and decays with graph distance", () => {
  const graph = buildMemoryGraph({
    longTerm: Array.from({ length: 6 }, (_, index) => ({
      ...baseRecord,
      id: index + 1,
    })),
    shortTerm: [],
    width: 900,
    height: 620,
  });
  graph.edges = [
    { id: "1-2", sourceId: 1, targetId: 2, tags: ["关系"] },
    { id: "2-3", sourceId: 2, targetId: 3, tags: ["关系"] },
    { id: "3-4", sourceId: 3, targetId: 4, tags: ["关系"] },
  ];
  const { controller } = makeController(graph);
  controller.simulation.stop();
  // 独立检验连边传播；完整标题碰撞也会推动非邻居，不能以非邻居位移当连边强度。
  for (const force of ["center", "x", "y", "charge"]) controller.simulation.force(force, null);
  for (const [id, node] of controller.nodesById) {
    node.x = id <= 4 ? 140 + (id - 1) * 130 : 150 + (id - 5) * 480;
    node.y = id <= 4 ? 160 : 470;
  }
  for (let index = 0; index < 100; index += 1) controller.simulation.tick();

  const before = new Map(
    [...controller.nodesById].map(([id, node]) => [id, { x: node.x || 0, y: node.y || 0 }]),
  );
  const dragged = controller.nodesById.get(1);
  assert.ok(dragged);
  dragged.fx = (dragged.x || 0) + 120;
  dragged.fy = dragged.y || 0;
  controller.simulation.alpha(1.0);
  for (let index = 0; index < 80; index += 1) controller.simulation.tick();

  const moved = (id) => {
    const node = controller.nodesById.get(id);
    const origin = before.get(id);
    return Math.hypot((node?.x || 0) - (origin?.x || 0), (node?.y || 0) - (origin?.y || 0));
  };
  const maxIsolatedMove = Math.max(moved(5), moved(6));
  assert.ok(
    moved(2) > maxIsolatedMove,
    `directly linked node 2 (moved=${moved(2)}) should move more than isolated nodes (max=${maxIsolatedMove})`,
  );
  assert.ok(moved(3) > 10, `two-hop node 3 should still react to the dragged chain (moved=${moved(3)})`);
});

test("the force simulation mixes long and short memories in one graph", () => {
  const graph = buildMemoryGraph({
    longTerm: [
      {
        ...baseRecord,
        id: 8,
        tags: ["牵引"],
      },
    ],
    shortTerm: [
      {
        ...baseRecord,
        id: 9,
        memory_type: "short_term",
        tags: ["牵引"],
        importance: 0.7,
      },
    ],
    width: 900,
    height: 620,
  });
  const { controller } = makeController(graph);

  assert.equal(controller.nodesById.size, 2);
  assert.equal("longSub" in controller, false);
  assert.equal("shortSub" in controller, false);
  assert.ok(graph.edges.some((edge) => edge.sourceId === 8 && edge.targetId === 9));
  controller.simulation.stop();
});

test("the force simulation has no inner wall for any node near the center", () => {
  const graph = buildMemoryGraph({
    longTerm: [
      {
        ...baseRecord,
        id: 10,
      },
    ],
    shortTerm: [],
    width: 900,
    height: 620,
  });
  const { controller } = makeController(graph);
  controller.simulation.stop();

  const dragged = controller.nodesById.get(10);
  assert.ok(dragged);
  dragged.x = graph.center.x + 0.1;
  dragged.y = graph.center.y;
  dragged.fx = graph.center.x + 0.1;
  dragged.fy = graph.center.y;
  dragged.vx = 0;
  dragged.vy = 0;
  controller.simulation.alpha(0);
  controller.simulation.tick();

  assert.ok(Math.hypot((dragged.x || 0) - graph.center.x, (dragged.y || 0) - graph.center.y) < 1);
});

test("a released node rebounds toward the free graph cloud instead of staying pinned at an edge", () => {
  const graph = buildMemoryGraph({
    longTerm: Array.from({ length: 12 }, (_, index) => ({
      ...baseRecord,
      id: index + 20,
      title: `长期 ${index}`,
    })),
    shortTerm: [],
    width: 900,
    height: 620,
  });
  const { controller } = makeController(graph);
  controller.simulation.stop();

  const graphNode = graph.nodes[0];
  const dragged = controller.nodesById.get(graphNode.id);
  assert.ok(dragged);
  dragged.x = graph.bounds.maxX - 8;
  dragged.y = graph.center.y;
  dragged.fx = null;
  dragged.fy = null;
  controller.simulation.alpha(0.92);
  const beforeDistance = Math.hypot((dragged.x || 0) - graph.center.x, (dragged.y || 0) - graph.center.y);

  for (let index = 0; index < 90; index += 1) controller.simulation.tick();

  const afterDistance = Math.hypot((dragged.x || 0) - graph.center.x, (dragged.y || 0) - graph.center.y);
  assert.ok(afterDistance < beforeDistance);
});
