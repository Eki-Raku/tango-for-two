import { clampNodeToViewport, type MemoryGraph } from "./memoryGraphModel";
import { footprintOverlap, type NodeFootprint } from "./memoryGraphGeometry";
import type { MemoryForceNode } from "./memoryGraphPhysics";

type Point = NodeFootprint & { node: MemoryForceNode; x: number; y: number; reachX: number; reachY: number };
const DAMPING = 0.62;
const fixed = (point: Point) => point.node.fx != null || point.node.fy != null;

/** 计算沿指定连续向量可移动的比例，边界和被拖住的节点不会被避碰越过。 */
function availableMove(point: Point, dx: number, dy: number, graph: MemoryGraph): number {
  if (fixed(point)) return 0;
  const box = graph.bounds;
  return Math.max(0, Math.min(1,
    dx > 0 ? (box.maxX - point.right - point.x) / dx : dx < 0 ? (box.minX + point.left - point.x) / dx : 1,
    dy > 0 ? (box.maxY - point.bottom - point.y) / dy : dy < 0 ? (box.minY + point.top - point.y) / dy : 1));
}

/** 优先平分位移，剩余部分由仍有空间的一侧承担，保持所有点在真实文字边界内。 */
function separate(a: Point, b: Point, dx: number, dy: number, graph: MemoryGraph): number {
  const aLimit = availableMove(a, -dx, -dy, graph);
  const bLimit = availableMove(b, dx, dy, graph);
  const aShare = Math.min(aLimit, Math.max(0.5, 1 - bLimit));
  const bShare = Math.min(bLimit, 1 - aShare);
  a.x -= dx * aShare;
  a.y -= dy * aShare;
  b.x += dx * bShare;
  b.y += dy * bShare;
  return aShare + bShare;
}

/** 包住真实矩形的椭圆安全区沿中心连线推开，避免等高标题被压成齐整的行列。 */
function resolvePair(a: Point, b: Point, graph: MemoryGraph): boolean {
  if (fixed(a) && fixed(b)) return false;
  const radiusX = a.reachX + b.reachX;
  const radiusY = a.reachY + b.reachY;
  let dx = b.x + (b.right - b.left) / 2 - a.x - (a.right - a.left) / 2;
  let dy = b.y + (b.bottom - b.top) / 2 - a.y - (a.bottom - a.top) / 2;
  let distance = Math.hypot(dx / radiusX, dy / radiusY);
  if (distance >= 1) return false;
  if (Math.hypot(dx, dy) < 0.01) {
    const angle = (a.node.id * 0.618 + b.node.id * 0.382) * Math.PI;
    dx = Math.cos(angle);
    dy = Math.sin(angle);
    distance = Math.hypot(dx / radiusX, dy / radiusY);
  }
  const scale = (1.001 - distance) / distance;
  const moveX = dx * scale, moveY = dy * scale;
  if (availableMove(a, -moveX, -moveY, graph) + availableMove(b, moveX, moveY, graph) >= 1) {
    separate(a, b, moveX, moveY, graph);
    return true;
  }
  const sx = dx < 0 ? -1 : 1, sy = dy < 0 ? -1 : 1;
  const separationX = Math.sqrt(Math.max(0, 1 - (dy / radiusY) ** 2)) * radiusX - Math.abs(dx);
  const separationY = Math.sqrt(Math.max(0, 1 - (dx / radiusX) ** 2)) * radiusY - Math.abs(dy);
  const candidates = [{ x: (separationX + 0.1) * sx, y: 0 }, { x: 0, y: (separationY + 0.1) * sy }]
    .sort((first, second) => Math.hypot(first.x, first.y) - Math.hypot(second.x, second.y));
  const vector = candidates.find(({ x, y }) => availableMove(a, -x, -y, graph) + availableMove(b, x, y, graph) >= 1);
  if (vector) separate(a, b, vector.x, vector.y, graph);
  else separate(a, b, moveX, moveY, graph);
  return true;
}

function nearbyPairs(points: Point[], inspect: (first: Point, second: Point) => boolean) {
  const bounds = points.map(point => {
    const x = point.x + (point.right - point.left) / 2;
    const y = point.y + (point.bottom - point.top) / 2;
    return { point, left: x - point.reachX, right: x + point.reachX,
      top: y - point.reachY, bottom: y + point.reachY };
  }).sort((a, b) => a.left - b.left);
  let changed = false;
  for (let index = 0; index < bounds.length; index++) {
    const first = bounds[index];
    for (let next = index + 1; next < bounds.length && bounds[next].left <= first.right; next++) {
      const second = bounds[next];
      if (first.top > second.bottom || second.top > first.bottom) continue;
      changed = inspect(first.point, second.point) || changed;
    }
  }
  return changed;
}

/** 投影下一帧的完整标题及命中矩形；冷却只保留已无重叠的连续解，拖动重新加热后继续力导。 */
export function memoryFootprintForce(nodes: MemoryForceNode[], graph: MemoryGraph) {
  const boxes = new Map(graph.nodes.map((node) => [node.id, node.layout.footprint]));
  let settled: Map<number, { x: number; y: number }> | null = null;
  return (alpha: number) => {
    if (alpha >= 0.05 || nodes.some((node) => node.fx != null || node.fy != null)) settled = null;
    if (settled) {
      for (const node of nodes) {
        const point = settled.get(node.id)!;
        node.vx = (point.x - (node.x || 0)) / DAMPING;
        node.vy = (point.y - (node.y || 0)) / DAMPING;
      }
      return;
    }
    const points: Point[] = nodes.map((node) => {
      const box = boxes.get(node.id)!;
      const point = { node, ...box, reachX: (box.left + box.right) / Math.SQRT2 + 4,
        reachY: (box.top + box.bottom) / Math.SQRT2 + 4, x: node.fx ?? ((node.x || 0) + (node.vx || 0) * DAMPING),
        y: node.fy ?? ((node.y || 0) + (node.vy || 0) * DAMPING) };
      if (!fixed(point)) Object.assign(point, clampNodeToViewport({ ...point, bounds: graph.bounds, footprint: box }));
      return point;
    });
    for (let pass = 0; pass < 8; pass++) {
      if (!nearbyPairs(points, (a, b) => resolvePair(a, b, graph))) break;
    }
    for (const point of points) {
      if (point.node.fx == null) point.node.vx = (point.x - (point.node.x || 0)) / DAMPING;
      if (point.node.fy == null) point.node.vy = (point.y - (point.node.y || 0)) / DAMPING;
    }
    if (alpha < 0.005 && !points.some(fixed)) {
      const hasOverlap = nearbyPairs(points, (a, b) => {
        const overlap = footprintOverlap(a, b, 0);
        return overlap.x > 0.01 && overlap.y > 0.01;
      });
      if (!hasOverlap) settled = new Map(points.map(({ node, x, y }) => [node.id, { x, y }]));
    }
  };
}
