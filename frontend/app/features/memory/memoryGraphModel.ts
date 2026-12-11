import type { MemoryRecord } from "~/lib/api";
import { memoryTagLabel } from "./memoryTagPresentation";
import { defaultGraphTypography, layoutMemoryLabel, type GraphTypography, type NodeLabelLayout, type NodeFootprint } from "./memoryGraphGeometry";

export type MemoryGraphKind = "short_term" | "long_term";

export type MemoryGraphNode = {
  id: number;
  kind: MemoryGraphKind;
  record: MemoryRecord;
  label: string;
  text: string;
  tags: string[];
  topics: string[];
  importance: number;
  x: number;
  y: number;
  layout: NodeLabelLayout;
};

export type MemoryGraphEdge = {
  id: string;
  sourceId: number;
  targetId: number;
  tags: string[];
};

export type MemoryGraphBounds = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
};

export type MemoryGraph = {
  nodes: MemoryGraphNode[];
  edges: MemoryGraphEdge[];
  center: { x: number; y: number };
  bounds: MemoryGraphBounds;
  fieldRadius: number;
  stats: {
    diaryIgnored: number;
  };
};

export type MemoryGraphPositions = Record<number, { x: number; y: number }>;

type BuildMemoryGraphInput = {
  longTerm?: MemoryRecord[];
  shortTerm?: MemoryRecord[];
  diary?: MemoryRecord[];
  width: number;
  height: number;
  typography?: GraphTypography;
};

const TAG_STOP_WORDS = new Set([
  "diary",
  "reflection",
  "memory",
  "记忆",
  "日记",
  "短期",
  "长期",
  "事件",
  "对话",
  "聊天",
]);

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const clampScore = (value: number | undefined, fallback: number) => {
  if (typeof value !== "number" || Number.isNaN(value)) return fallback;
  return clamp(value, 0, 1);
};

const normalizeTokens = (items: unknown): string[] => {
  if (!Array.isArray(items)) return [];
  return Array.from(
    new Set(
      items
        .map((item) => String(item || "").trim())
        .filter(Boolean),
    ),
  );
};

const nodeText = (record: MemoryRecord) =>
  [
    record.title,
    record.summary,
    record.content,
    ...(record.tags || []),
    ...(record.tags || []).map(memoryTagLabel),
    ...(record.topics || []),
  ]
    .filter(Boolean)
    .join(" ")
    .toLocaleLowerCase();

const hashNodeId = (id: number) => {
  const value = Math.sin(id * 12.9898) * 43758.5453;
  return value - Math.floor(value);
};

const graphBoundsFor = (width: number, height: number): MemoryGraphBounds => {
  const inset = 42;
  return {
    minX: inset,
    minY: inset,
    maxX: width - inset,
    maxY: height - inset,
  };
};

const graphFieldRadius = (count: number, width: number, height: number) => {
  const base = Math.min(width, height);
  return Math.min(
    base * 0.46,
    Math.max(108, base * 0.2 + Math.sqrt(count) * 18 + Math.log2(count + 1) * 10),
  );
};

const interleaveMemories = (
  longTerm: MemoryRecord[],
  shortTerm: MemoryRecord[],
): Array<{ record: MemoryRecord; kind: MemoryGraphKind }> => {
  const result: Array<{ record: MemoryRecord; kind: MemoryGraphKind }> = [];
  const max = Math.max(longTerm.length, shortTerm.length);
  for (let index = 0; index < max; index += 1) {
    if (longTerm[index]) result.push({ record: longTerm[index], kind: "long_term" });
    if (shortTerm[index]) result.push({ record: shortTerm[index], kind: "short_term" });
  }
  return result;
};

const makeNode = (
  item: { record: MemoryRecord; kind: MemoryGraphKind },
  index: number,
  count: number,
  center: { x: number; y: number },
  fieldRadius: number,
  stretch: { x: number; y: number },
): MemoryGraphNode => {
  const density = Math.sqrt((index + 0.5) / Math.max(count, 1));
  const kindBias = item.kind === "long_term" ? 0.82 : 1.02;
  const jitter = 0.82 + hashNodeId(item.record.id) * 0.36;
  const radius = Math.min(fieldRadius * 0.98, fieldRadius * density * kindBias * jitter);
  const angle = -Math.PI / 2 + index * GOLDEN_ANGLE + (hashNodeId(item.record.id + 17) - 0.5) * 0.44;

  return {
    id: item.record.id,
    kind: item.kind,
    record: item.record,
    label: item.record.summary || item.record.title || "未命名记忆",
    text: nodeText(item.record),
    tags: normalizeTokens(item.record.tags),
    topics: normalizeTokens(item.record.topics),
    importance: clampScore(item.record.importance, item.kind === "long_term" ? 0.65 : 0.35),
    x: center.x + Math.cos(angle) * radius * stretch.x,
    y: center.y + Math.sin(angle) * radius * stretch.y,
    layout: layoutMemoryLabel(item.record.summary || item.record.title || "未命名记忆", defaultGraphTypography, 180),
  };
};

const TAG_NEIGHBORS = 4;

const usefulSharedTags = (nodes: MemoryGraphNode[]) => {
  const members = new Map<string, MemoryGraphNode[]>();
  for (const node of nodes) {
    for (const tag of node.tags) {
      if (TAG_STOP_WORDS.has(tag.toLocaleLowerCase())) continue;
      const group = members.get(tag);
      if (group) group.push(node);
      else members.set(tag, [node]);
    }
  }
  const maxUsefulCount = Math.max(2, Math.floor(nodes.length * 0.62));
  return [...members].filter(([, group]) => group.length >= 2 && group.length <= maxUsefulCount);
};

const addEdge = (
  edges: Map<string, MemoryGraphEdge>,
  sourceId: number,
  targetId: number,
  tags: string[],
) => {
  if (sourceId === targetId) return;
  const [a, b] = sourceId < targetId ? [sourceId, targetId] : [targetId, sourceId];
  const id = `${a}-${b}`;
  const existing = edges.get(id);
  if (existing) {
    existing.tags = Array.from(new Set([...existing.tags, ...tags]));
    return;
  }
  edges.set(id, { id, sourceId: a, targetId: b, tags });
};

export function buildMemoryGraph(input: BuildMemoryGraphInput): MemoryGraph {
  const typography = input.typography || defaultGraphTypography;
  const longTerm = (input.longTerm || []).filter((item) => item.memory_type === "long_term");
  const shortTerm = (input.shortTerm || []).filter((item) => item.memory_type === "short_term");
  const allRecords = [...longTerm, ...shortTerm];
  const labelWidth = Math.max(120, Math.min(180, input.width * 0.42));
  const layouts = new Map(allRecords.map((record) => [record.id, layoutMemoryLabel(record.summary || record.title || "未命名记忆", typography, labelWidth)]));
  const boxes = [...layouts.values()].map((layout) => layout.footprint);
  const area = boxes.reduce((sum, box) => sum + (box.left + box.right + 16) * (box.top + box.bottom + 16), 0);
  // 按实际文字占地在两个方向留出自由排布空间；窄屏以平移访问云图，不排成单列。
  const aspect = clamp(input.width / Math.max(input.height, 1), 1.05, 1.6);
  const width = Math.max(320, input.width, Math.sqrt(area / 0.4 * aspect) + 84,
    ...boxes.map((box) => box.left + box.right + 84));
  const height = Math.max(320, input.height, Math.sqrt(area / 0.4 / aspect) + 84,
    ...boxes.map((box) => box.top + box.bottom + 84));
  const center = { x: width / 2, y: height / 2 };
  const bounds = graphBoundsFor(width, height);
  const ordered = interleaveMemories(longTerm, shortTerm);
  const fieldRadius = graphFieldRadius(ordered.length, width, height);
  const span = Math.min(width - 84, height - 84);
  const stretch = { x: (width - 84) / span, y: (height - 84) / span };
  const nodes = ordered.map((item, index) =>
    makeNode(item, index, ordered.length, center, fieldRadius, stretch),
  );
  for (const node of nodes) {
    node.layout = layouts.get(node.id)!;
    node.x -= (node.layout.footprint.right - node.layout.footprint.left) / 2;
    node.y -= (node.layout.footprint.bottom - node.layout.footprint.top) / 2;
  }

  const nodeIds = new Set(nodes.map((node) => node.id));
  const edges = new Map<string, MemoryGraphEdge>();

  for (const node of nodes) {
    for (const sourceId of node.record.source_memory_ids || []) {
      if (nodeIds.has(sourceId)) addEdge(edges, sourceId, node.id, ["source"]);
    }
  }

  const candidates = new Map<string, MemoryGraphEdge>();
  for (const [tag, group] of usefulSharedTags(nodes)) {
    // 沿两条坐标轴查相邻候选，候选数随标签成员数线性增长。
    for (const axis of ["x", "y"] as const) {
      group.sort((a, b) => a[axis] - b[axis] || a.id - b.id);
      for (const [index, node] of group.entries()) {
        for (const neighbor of group.slice(index + 1, index + 1 + TAG_NEIGHBORS)) {
          addEdge(candidates, node.id, neighbor.id, [tag]);
        }
      }
    }
  }
  const nodesById = new Map(nodes.map(node => [node.id, node]));
  const nearest = [...candidates.values()].map(edge => {
    const source = nodesById.get(edge.sourceId)!;
    const target = nodesById.get(edge.targetId)!;
    return { edge, distance: (source.x - target.x) ** 2 + (source.y - target.y) ** 2 };
  }).sort((a, b) => a.distance - b.distance || a.edge.sourceId - b.edge.sourceId || a.edge.targetId - b.edge.targetId);
  const tagDegrees = new Map<number, number>();
  for (const { edge } of nearest) {
    const { sourceId, targetId, tags } = edge;
    const sourceDegree = tagDegrees.get(sourceId) ?? 0;
    const targetDegree = tagDegrees.get(targetId) ?? 0;
    if (sourceDegree >= TAG_NEIGHBORS || targetDegree >= TAG_NEIGHBORS) continue;
    addEdge(edges, sourceId, targetId, tags);
    tagDegrees.set(sourceId, sourceDegree + 1);
    tagDegrees.set(targetId, targetDegree + 1);
  }

  return {
    nodes,
    edges: [...edges.values()],
    center,
    bounds,
    fieldRadius,
    stats: {
      diaryIgnored: (input.diary || []).filter((item) => item.memory_type === "diary").length,
    },
  };
}

export function clampNodeToViewport(input: {
  x: number;
  y: number;
  bounds: MemoryGraphBounds;
  nodeRadius?: number;
  footprint?: NodeFootprint;
}): { x: number; y: number } {
  const margin = (input.nodeRadius ?? 0) + 2;
  const box = input.footprint || { left: margin, right: margin, top: margin, bottom: margin };
  const minX = input.bounds.minX + box.left;
  const maxX = Math.max(minX, input.bounds.maxX - box.right);
  const minY = input.bounds.minY + box.top;
  const maxY = Math.max(minY, input.bounds.maxY - box.bottom);
  return {
    x: clamp(input.x, minX, maxX),
    y: clamp(input.y, minY, maxY),
  };
}

export function searchMemoryNodes(nodes: MemoryGraphNode[], query: string): MemoryGraphNode[] {
  const term = query.trim().toLocaleLowerCase();
  if (!term) return [];
  return nodes.filter((node) => node.text.includes(term));
}

export function graphNodeRadius(node: MemoryGraphNode): number {
  return node.kind === "long_term" ? 4.4 + node.importance * 2.6 : 3.8 + node.importance * 1.8;
}

export function remapNodePositionsForLayout(input: {
  nodes: MemoryGraphNode[];
  current: MemoryGraphPositions;
  previous: MemoryGraph | null;
  next: MemoryGraph;
}): MemoryGraphPositions {
  const scale = input.previous
    ? Math.min(
        input.next.fieldRadius / Math.max(input.previous.fieldRadius, 1),
        input.next.center.x / Math.max(input.previous.center.x, 1),
        input.next.center.y / Math.max(input.previous.center.y, 1),
      )
    : 1;
  const positions: MemoryGraphPositions = {};

  for (const node of input.nodes) {
    const current = input.current[node.id];
    if (!current || !input.previous) {
      positions[node.id] = clampNodeToViewport({
        x: node.x,
        y: node.y,
        bounds: input.next.bounds,
        nodeRadius: graphNodeRadius(node),
        footprint: node.layout.footprint,
      });
      continue;
    }
    positions[node.id] = clampNodeToViewport({
      x: input.next.center.x + (current.x - input.previous.center.x) * scale,
      y: input.next.center.y + (current.y - input.previous.center.y) * scale,
      bounds: input.next.bounds,
      nodeRadius: graphNodeRadius(node),
      footprint: node.layout.footprint,
    });
  }

  return positions;
}
