import assert from "node:assert/strict";
import test from "node:test";

import {
  buildMemoryGraph,
  clampNodeToViewport,
  graphNodeRadius,
  remapNodePositionsForLayout,
  searchMemoryNodes,
} from "../../../../app/features/memory/memoryGraphModel.ts";

const baseRecord = {
  id: 1,
  memory_type: "long_term",
  title: "共同秘密",
  summary: "雨夜里交换过一个秘密",
  content: "她记得雨夜里的约定。",
  tags: ["信任", "秘密", "diary"],
  topics: ["雨夜"],
  importance: 0.86,
  created_at: "2026-06-01T12:00:00",
};

test("buildMemoryGraph only turns short and long memories into nodes", () => {
  const graph = buildMemoryGraph({
    longTerm: [baseRecord],
    shortTerm: [
      {
        ...baseRecord,
        id: 2,
        memory_type: "short_term",
        title: "旧伞",
        tags: ["信任", "雨夜"],
      },
    ],
    diary: [
      {
        ...baseRecord,
        id: 3,
        memory_type: "diary",
        title: "2026-06-01 日记",
        tags: ["diary", "reflection"],
      },
    ],
    width: 800,
    height: 600,
  });

  assert.deepEqual(graph.nodes.map((node) => node.id).sort(), [1, 2]);
  assert.equal(graph.nodes.find((node) => node.id === 1)?.kind, "long_term");
  assert.equal(graph.nodes.find((node) => node.id === 2)?.kind, "short_term");
  assert.equal(graph.stats.diaryIgnored, 1);
});

test("buildMemoryGraph draws one useful edge per pair and filters generic tags", () => {
  const graph = buildMemoryGraph({
    longTerm: [
      baseRecord,
      {
        ...baseRecord,
        id: 4,
        title: "边界感",
        tags: ["信任", "秘密", "memory"],
        importance: 0.7,
      },
    ],
    shortTerm: [
      {
        ...baseRecord,
        id: 5,
        memory_type: "short_term",
        title: "无关片段",
        tags: ["临时"],
      },
    ],
    width: 800,
    height: 600,
  });

  assert.equal(graph.edges.length, 1);
  assert.equal(graph.edges[0].sourceId, 1);
  assert.equal(graph.edges[0].targetId, 4);
  assert.deepEqual(new Set(graph.edges[0].tags), new Set(["秘密", "信任"]));
});

test("buildMemoryGraph filters ubiquitous shared tags so role names do not collapse the graph into a clique", () => {
  const records = Array.from({ length: 8 }, (_, index) => ({
    ...baseRecord,
    id: index + 10,
    title: `记忆 ${index}`,
    tags: [
      "星桥",
      index < 3 ? "边界承诺" : `局部-${index}`,
    ],
  }));
  const graph = buildMemoryGraph({
    longTerm: records,
    shortTerm: [],
    width: 900,
    height: 620,
  });
  const cliqueEdgeCount = (records.length * (records.length - 1)) / 2;

  assert.ok(graph.edges.length < cliqueEdgeCount);
  assert.ok(graph.edges.every((edge) => !edge.tags.includes("星桥")));
  assert.ok(graph.edges.some((edge) => edge.tags.includes("边界承诺")));
});

test("buildMemoryGraph lays out long and short memories in one free graph cloud", () => {
  const graph = buildMemoryGraph({
    longTerm: Array.from({ length: 8 }, (_, index) => ({
      ...baseRecord,
      id: index + 10,
      title: `长期 ${index}`,
    })),
    shortTerm: Array.from({ length: 8 }, (_, index) => ({
      ...baseRecord,
      id: index + 100,
      memory_type: "short_term",
      title: `短期 ${index}`,
    })),
    width: 900,
    height: 620,
  });
  const longDistances = graph.nodes
    .filter((node) => node.kind === "long_term")
    .map((node) => Math.hypot(node.x - graph.center.x, node.y - graph.center.y));
  const shortDistances = graph.nodes
    .filter((node) => node.kind === "short_term")
    .map((node) => Math.hypot(node.x - graph.center.x, node.y - graph.center.y));

  assert.equal("boundaryRadius" in graph, false);
  assert.equal("longRadius" in graph, false);
  assert.equal("shortRadius" in graph, false);
  assert.ok(Math.max(...longDistances) > Math.min(...shortDistances));
  assert.ok(Math.max(...shortDistances) > Math.min(...longDistances));
});

test("clampNodeToViewport only keeps nodes inside the canvas edge, not away from the center", () => {
  const graph = buildMemoryGraph({
    longTerm: [baseRecord],
    shortTerm: [],
    width: 900,
    height: 620,
  });
  const centerPoint = clampNodeToViewport({
    x: graph.center.x + 0.1,
    y: graph.center.y,
    bounds: graph.bounds,
    nodeRadius: 7,
  });
  const edgePoint = clampNodeToViewport({
    x: -100,
    y: 900,
    bounds: graph.bounds,
    nodeRadius: 7,
  });

  assert.ok(Math.hypot(centerPoint.x - graph.center.x, centerPoint.y - graph.center.y) < 1);
  assert.ok(edgePoint.x >= graph.bounds.minX + 7);
  assert.ok(edgePoint.y <= graph.bounds.maxY - 7);
});

test("graph field radius grows with total memory count without creating a semantic ring", () => {
  const empty = buildMemoryGraph({
    longTerm: [],
    shortTerm: [],
    width: 900,
    height: 620,
  });
  const sparse = buildMemoryGraph({
    longTerm: Array.from({ length: 3 }, (_, index) => ({
      ...baseRecord,
      id: index + 10,
      title: `长期 ${index}`,
    })),
    shortTerm: [],
    width: 900,
    height: 620,
  });
  const dense = buildMemoryGraph({
    longTerm: Array.from({ length: 24 }, (_, index) => ({
      ...baseRecord,
      id: index + 100,
      title: `长期 ${index}`,
    })),
    shortTerm: [],
    width: 900,
    height: 620,
  });
  const mixed = buildMemoryGraph({
    longTerm: Array.from({ length: 12 }, (_, index) => ({
      ...baseRecord,
      id: index + 200,
      title: `长期 ${index}`,
    })),
    shortTerm: Array.from({ length: 12 }, (_, index) => ({
      ...baseRecord,
      id: index + 300,
      memory_type: "short_term",
      title: `短期 ${index}`,
    })),
    width: 900,
    height: 620,
  });

  assert.ok(sparse.fieldRadius > empty.fieldRadius);
  assert.ok(dense.fieldRadius > sparse.fieldRadius);
  // 同数量标题的实际占地可不同；云的尺度由几何和总量决定，不由记忆类别分圈。
  assert.ok(mixed.fieldRadius > sparse.fieldRadius);
  assert.ok(dense.fieldRadius <= Math.min(dense.center.x, dense.center.y) * 2 * 0.46);
});

test("node positions remap around the measured graph center when the canvas size changes", () => {
  const previous = buildMemoryGraph({
    longTerm: [baseRecord],
    shortTerm: [],
    width: 980,
    height: 640,
  });
  const next = buildMemoryGraph({
    longTerm: [baseRecord],
    shortTerm: [],
    width: 760,
    height: 520,
  });
  const previousNode = previous.nodes[0];
  const remapped = remapNodePositionsForLayout({
    nodes: next.nodes,
    current: {
      [previousNode.id]: {
        x: previous.center.x - 90,
        y: previous.center.y + 30,
      },
    },
    previous,
    next,
  });
  const point = remapped[previousNode.id];

  assert.ok(point.x < next.center.x);
  assert.ok(point.y > next.center.y);
  assert.ok(Math.abs(point.x - next.center.x) < 90);
  assert.ok(Math.abs(point.y - next.center.y) < 30);
});

test("a dense narrow-screen graph reserves two-dimensional space for readable titles", () => {
  const graph = buildMemoryGraph({
    width: 390, height: 600,
    longTerm: Array.from({ length: 33 }, (_, index) => ({
      ...baseRecord, id: index + 1, title: `同类记忆可以有关联，同时仍要看清每一条不同的记忆标题 ${index + 1}`,
    })),
  });
  const width = graph.bounds.maxX - graph.bounds.minX;
  const height = graph.bounds.maxY - graph.bounds.minY;
  assert.ok(width > 390, "a dense cloud can extend horizontally beyond the narrow viewport");
  assert.ok(height < width * 1.5, "space must not be a one-column title-capacity list");
  assert.equal(graph.nodes.length, 33);
  assert.ok(graph.nodes.every(node => node.layout.fontSize === 14));
});

test("buildMemoryGraph adds explicit memory-source links before tag similarity links", () => {
  const graph = buildMemoryGraph({
    longTerm: [
      baseRecord,
      {
        ...baseRecord,
        id: 9,
        title: "后续确认",
        tags: ["独立"],
        source_memory_ids: [1],
      },
    ],
    shortTerm: [],
    width: 800,
    height: 600,
  });

  assert.equal(graph.edges.length, 1);
  assert.equal(graph.edges[0].sourceId, 1);
  assert.equal(graph.edges[0].targetId, 9);
  assert.deepEqual(graph.edges[0].tags, ["source"]);
});

test("graph nodes stay Obsidian-like small dots", () => {
  const graph = buildMemoryGraph({
    longTerm: [baseRecord],
    shortTerm: [
      {
        ...baseRecord,
        id: 7,
        memory_type: "short_term",
        importance: 1,
      },
    ],
    width: 800,
    height: 600,
  });
  const longNode = graph.nodes.find((node) => node.kind === "long_term");
  const shortNode = graph.nodes.find((node) => node.kind === "short_term");

  assert.ok(longNode);
  assert.ok(shortNode);
  assert.ok(graphNodeRadius(longNode) <= 7);
  assert.ok(graphNodeRadius(shortNode) <= 6);
});

test("searchMemoryNodes matches title, content, tags, and topics", () => {
  const graph = buildMemoryGraph({
    longTerm: [baseRecord],
    shortTerm: [
      {
        ...baseRecord,
        id: 6,
        memory_type: "short_term",
        title: "早餐",
        summary: "早晨的片段",
        content: "她记住了早晨的牛奶。",
        tags: ["日常"],
        topics: ["早餐"],
      },
    ],
    width: 800,
    height: 600,
  });

  assert.deepEqual(searchMemoryNodes(graph.nodes, "雨夜").map((node) => node.id), [1]);
  assert.deepEqual(searchMemoryNodes(graph.nodes, "日常").map((node) => node.id), [6]);
  assert.deepEqual(searchMemoryNodes(graph.nodes, "不存在"), []);
});
