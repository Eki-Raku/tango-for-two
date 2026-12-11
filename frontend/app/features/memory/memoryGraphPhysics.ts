import {
  forceCenter,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";

import {
  clampNodeToViewport,
  graphNodeRadius,
  type MemoryGraph,
  type MemoryGraphKind,
  type MemoryGraphPositions,
} from "./memoryGraphModel";
import { memoryFootprintForce } from "./memoryGraphCollision";

export type MemoryForceNode = SimulationNodeDatum & {
  id: number;
  kind: MemoryGraphKind;
  importance: number;
};

type MemoryForceLink = SimulationLinkDatum<MemoryForceNode> & {
  tags?: string[];
};

export type MemoryGraphSimulationController = {
  simulation: Simulation<MemoryForceNode, MemoryForceLink>;
  nodesById: Map<number, MemoryForceNode>;
  dispose: () => void;
};

const linkStrength = (link: MemoryForceLink) =>
  link.tags?.includes("source") ? 0.22 : 0.12;

const constrainToViewport = (node: MemoryForceNode, graph: MemoryGraph, graphNode: MemoryGraph["nodes"][number]) => {
  if (node.fx != null || node.fy != null) return;
  const clamped = clampNodeToViewport({
    x: node.x ?? graph.center.x,
    y: node.y ?? graph.center.y,
    bounds: graph.bounds,
    nodeRadius: graphNodeRadius(graphNode),
    footprint: graphNode.layout.footprint,
  });
  if (clamped.x === node.x && clamped.y === node.y) return;
  node.x = clamped.x;
  node.y = clamped.y;
  node.vx = (node.vx || 0) * 0.35;
  node.vy = (node.vy || 0) * 0.35;
};

export function createMemoryGraphSimulation(input: {
  graph: MemoryGraph;
  positions: MemoryGraphPositions;
  prepareFirstLayout?: boolean;
  onTick: (positions: MemoryGraphPositions) => void;
}): MemoryGraphSimulationController {
  const nodes: MemoryForceNode[] = input.graph.nodes.map((node) => ({
    id: node.id,
    kind: node.kind,
    importance: node.importance,
    x: input.positions[node.id]?.x ?? node.x,
    y: input.positions[node.id]?.y ?? node.y,
  }));
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const links: MemoryForceLink[] = input.graph.edges.map((edge) => ({
    source: edge.sourceId,
    target: edge.targetId,
    tags: edge.tags,
  }));
  const footprints = new Map(input.graph.nodes.map((node) => [node.id, node.layout.footprint]));
  const graphNodes = new Map(input.graph.nodes.map((node) => [node.id, node]));
  const offsetX = (node: MemoryForceNode) => {
    const box = footprints.get(node.id)!;
    return (box.right - box.left) / 2;
  };
  const offsetY = (node: MemoryForceNode) => {
    const box = footprints.get(node.id)!;
    return (box.bottom - box.top) / 2;
  };
  const meanOffsetX = nodes.reduce((sum, node) => sum + offsetX(node), 0) / Math.max(nodes.length, 1);
  const meanOffsetY = nodes.reduce((sum, node) => sum + offsetY(node), 0) / Math.max(nodes.length, 1);
  const linkDistance = (link: MemoryForceLink) => {
    const source = footprints.get((link.source as MemoryForceNode).id)!;
    const target = footprints.get((link.target as MemoryForceNode).id)!;
    const sourceSize = Math.hypot(source.left + source.right, source.top + source.bottom);
    const targetSize = Math.hypot(target.left + target.right, target.top + target.bottom);
    return Math.max(link.tags?.includes("source") ? 100 : 130,
      (sourceSize + targetSize) * (link.tags?.includes("source") ? 0.62 : 0.78));
  };

  let lastPaint = -Infinity;
  let layoutFrame: number | undefined;
  const constrain = () => {
    for (const node of nodes) constrainToViewport(node, input.graph, graphNodes.get(node.id)!);
  };
  const publish = () => {
    lastPaint = performance.now();
    input.onTick(Object.fromEntries(nodes.map(node => [node.id, { x: node.x!, y: node.y! }])));
  };
  const simulation = forceSimulation<MemoryForceNode, MemoryForceLink>(nodes)
    .alpha(1)
    .alphaDecay(0.023)
    .alphaMin(0.0001)
    .velocityDecay(0.38)
    .force("center", forceCenter<MemoryForceNode>(input.graph.center.x - meanOffsetX, input.graph.center.y - meanOffsetY).strength(0.018))
    .force(
      "x",
      forceX<MemoryForceNode>((node) => input.graph.center.x - offsetX(node)).strength((node) =>
        node.kind === "long_term" ? 0.008 : 0.006,
      ),
    )
    .force(
      "y",
      forceY<MemoryForceNode>((node) => input.graph.center.y - offsetY(node)).strength((node) =>
        node.kind === "long_term" ? 0.008 : 0.006,
      ),
    )
    .force(
      "link",
      forceLink<MemoryForceNode, MemoryForceLink>(links)
        .id((node) => node.id)
        .distance(linkDistance)
        .strength(linkStrength)
        .iterations(2),
    )
    .force(
      "charge",
      forceManyBody<MemoryForceNode>()
        .strength((node) => {
          const box = footprints.get(node.id)!;
          return -Math.max(40, (box.left + box.right) * (box.top + box.bottom) * 0.018) - node.importance * 8;
        })
        .distanceMax(Math.max(130, input.graph.fieldRadius * 1.45))
        .distanceMin(14)
        .theta(0.9),
    )
    .force("footprint", memoryFootprintForce(nodes, input.graph))
    .on("tick", () => {
      constrain();
      if (performance.now() - lastPaint >= 33) publish();
    })
    .on("end", publish);

  if (input.prepareFirstLayout) {
    simulation.stop();
    const prepare = () => {
      const deadline = performance.now() + 5;
      for (let tick = 0; tick < 16 && simulation.alpha() >= 0.004; tick++) {
        simulation.tick();
        constrain();
        if (performance.now() >= deadline) break;
      }
      if (simulation.alpha() >= 0.004) layoutFrame = requestAnimationFrame(prepare);
      else publish();
    };
    layoutFrame = requestAnimationFrame(prepare);
  }

  return { simulation, nodesById, dispose: () => {
    if (layoutFrame !== undefined) cancelAnimationFrame(layoutFrame);
    simulation.stop();
  } };
}
