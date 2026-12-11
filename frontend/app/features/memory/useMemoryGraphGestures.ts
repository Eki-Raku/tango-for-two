import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction, type RefObject, type PointerEvent, type MouseEvent } from "react";
import { clampNodeToViewport, graphNodeRadius, type MemoryGraph, type MemoryGraphNode, type MemoryGraphPositions } from "./memoryGraphModel";
import type { MemoryGraphSimulationController } from "./memoryGraphPhysics";
import { COARSE_NODE_DRAG_HOLD_MS, NODE_DRAG_CLICK_THRESHOLD, type DragState, type GraphSize, type ViewTransform } from "./memoryGraphCanvasShared";
import { wheelView, zoomViewAt } from "./memoryGraphViewport";

type Props = {
  stageRef: RefObject<HTMLDivElement | null>;
  size: GraphSize | null;
  view: ViewTransform;
  setView: Dispatch<SetStateAction<ViewTransform>>;
  graph: MemoryGraph | null;
  nodeById: Map<number, MemoryGraphNode>;
  simulationRef: RefObject<MemoryGraphSimulationController | null>;
  nodePositionsRef: RefObject<MemoryGraphPositions>;
  setNodePositions: Dispatch<SetStateAction<MemoryGraphPositions>>;
  selectMemoryNode: (id: number | null) => void;
  focusWithoutPanning: (element: SVGElement) => void;
};

/** 图谱手势只接管 SVG；搜索框、详情文字和编辑器保留原生选择与滚动。 */
export function useMemoryGraphGestures({ stageRef, size, view, setView, graph, nodeById, simulationRef, nodePositionsRef, setNodePositions, selectMemoryNode, focusWithoutPanning }: Props) {
  const [drag, setDragState] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const suppressNextNodeClickRef = useRef<number | null>(null);
  const suppressClickTimerRef = useRef<number | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ x: number; y: number; distance: number } | null>(null);
  const pinched = useRef(false);
  const zoomFrame = useRef<number | null>(null);
  const zoomTarget = useRef<number | null>(null);
  const nodeFrame = useRef<number | null>(null);
  const nodeTarget = useRef<{ id: number; x: number; y: number; released: boolean } | null>(null);
  const cancelZoom = () => {
    if (zoomFrame.current !== null) cancelAnimationFrame(zoomFrame.current);
    zoomFrame.current = null;
    zoomTarget.current = null;
  };
  const stopNodeMotion = useCallback(() => {
    if (nodeFrame.current !== null) cancelAnimationFrame(nodeFrame.current);
    const target = nodeTarget.current;
    const node = target && simulationRef.current?.nodesById.get(target.id);
    if (node) { node.fx = null; node.fy = null; }
    nodeFrame.current = null;
    nodeTarget.current = null;
    simulationRef.current?.simulation.alphaTarget(0);
  }, [simulationRef]);
  const setDrag = (next: DragState | null) => { dragRef.current = next; setDragState(next); };
  const commitView = (next: ViewTransform) => { viewRef.current = next; setView(next); };

  useEffect(() => () => {
    cancelZoom();
    stopNodeMotion();
    if (suppressClickTimerRef.current !== null) window.clearTimeout(suppressClickTimerRef.current);
  }, [stopNodeMotion]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const handleWheel = (event: WheelEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const svg = target.closest<SVGSVGElement>("[data-memory-canvas]");
      if (!svg || !size) return;
      event.preventDefault();
      cancelZoom();
      const rect = svg.getBoundingClientRect();
      const next = wheelView(viewRef.current, event, {
        x: (event.clientX - rect.left) * size.width / rect.width,
        y: (event.clientY - rect.top) * size.height / rect.height,
      }, { x: size.width / rect.width, y: size.height / rect.height }, size.height);
      viewRef.current = next;
      setView(next);
    };
    stage.addEventListener("wheel", handleWheel, { passive: false });
    return () => stage.removeEventListener("wheel", handleWheel);
  }, [stageRef, size, setView]);

  function pinchPoint() {
    const [a, b] = [...pointers.current.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
  }

  function beginPointer(event: PointerEvent<SVGElement>) {
    if (event.button !== 0) return false;
    event.preventDefault();
    cancelZoom();
    stopNodeMotion();
    if (pointers.current.size === 0) pinched.current = false;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    event.currentTarget.setPointerCapture(event.pointerId);
    if (pointers.current.size < 2) return true;
    if (dragRef.current?.type === "node") {
      const forceNode = simulationRef.current?.nodesById.get(dragRef.current.nodeId);
      if (forceNode) { forceNode.fx = null; forceNode.fy = null; }
      simulationRef.current?.simulation.alphaTarget(0);
    }
    setDrag(null);
    pinch.current = pinchPoint();
    pinched.current = true;
    return false;
  }
  const pointFromPointer = useCallback(
    (event: PointerEvent<SVGSVGElement>) => {
      if (!size) return null;
      const rect = event.currentTarget.getBoundingClientRect();
      return {
        x: (((event.clientX - rect.left) / rect.width) * size.width - view.x) / view.scale,
        y: (((event.clientY - rect.top) / rect.height) * size.height - view.y) / view.scale,
      };
    },
    [size, view.scale, view.x, view.y],
  );

  const handleStagePointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return;
    if (!beginPointer(event)) return;
    setDrag({
      type: "stage",
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: viewRef.current,
    });
  };

  const handleNodePointerDown = (event: PointerEvent<SVGGElement>, node: MemoryGraphNode) => {
    event.stopPropagation();
    if (!beginPointer(event)) return;
    const requiresLongPress =
      event.pointerType === "touch" ||
      (typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches);
    if (!requiresLongPress) {
      const forceNode = simulationRef.current?.nodesById.get(node.id);
      if (forceNode) {
        forceNode.fx = node.x;
        forceNode.fy = node.y;
      }
    }
    setDrag({
      type: "node",
      pointerId: event.pointerId,
      nodeId: node.id,
      startX: event.clientX,
      startY: event.clientY,
      origin: viewRef.current,
      startedAt: performance.now(),
      requiresLongPress,
      moved: false,
    });
  };

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    if (!pointers.current.has(event.pointerId) || !size) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const rect = event.currentTarget.getBoundingClientRect();
    if (pinch.current && pointers.current.size >= 2) {
      const next = pinchPoint();
      const previous = pinch.current;
      const current = viewRef.current;
      const panned = { ...current, x: current.x + (next.x - previous.x) * size.width / rect.width, y: current.y + (next.y - previous.y) * size.height / rect.height };
      commitView(zoomViewAt(panned, { x: (next.x - rect.left) * size.width / rect.width, y: (next.y - rect.top) * size.height / rect.height }, current.scale * next.distance / previous.distance));
      pinch.current = next;
      return;
    }
    let drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    const pastThreshold = Math.hypot(dx, dy) > NODE_DRAG_CLICK_THRESHOLD;
    if (drag.type === "node" && drag.requiresLongPress && !drag.moved) {
      if (!pastThreshold) return;
      if (performance.now() - drag.startedAt < COARSE_NODE_DRAG_HOLD_MS) {
        drag = { type: "stage", pointerId: drag.pointerId, startX: drag.startX, startY: drag.startY,
          origin: drag.origin, startingNodeId: drag.nodeId };
        setDrag(drag);
      }
    }
    if (drag.type === "stage") {
      commitView({
        ...drag.origin,
        x: drag.origin.x + dx * size.width / rect.width,
        y: drag.origin.y + dy * size.height / rect.height,
      });
      return;
    }
    const node = nodeById.get(drag.nodeId);
    if (!node || !graph) return;
    const moved = drag.moved || pastThreshold;
    if (moved !== drag.moved) {
      setDrag({ ...drag, moved });
      const controller = simulationRef.current;
      if (controller) {
        controller.simulation.alphaTarget(0.25).alpha(0.6).restart();
      }
    }
    const point = pointFromPointer(event);
    if (!point) return;
    const boundary = clampNodeToViewport({ ...point, bounds: graph.bounds,
      nodeRadius: graphNodeRadius(node), footprint: node.layout.footprint });
    const allowance = 32 / viewRef.current.scale;
    const rubber = (delta: number) => allowance * Math.tanh(delta / (allowance * 3));
    nodeTarget.current = { id: node.id, x: boundary.x + rubber(point.x - boundary.x),
      y: boundary.y + rubber(point.y - boundary.y), released: false };
    startNodeMotion();
  };

  // 指针只更新目标；逐帧限速推进固定点，让现有连线力沿真实关系传递。
  function startNodeMotion() {
    if (nodeFrame.current !== null) return;
    let previous = performance.now();
    const step = (now: number) => {
      const target = nodeTarget.current;
      const node = target && simulationRef.current?.nodesById.get(target.id);
      if (!target || !node) { nodeFrame.current = null; return; }
      const dt = Math.min(32, Math.max(1, now - previous));
      previous = now;
      const dx = target.x - (node.fx ?? node.x ?? target.x);
      const dy = target.y - (node.fy ?? node.y ?? target.y);
      const distance = Math.hypot(dx, dy);
      const fraction = Math.min(1 - Math.exp(-dt / 55), (0.9 * dt / viewRef.current.scale) / Math.max(distance, 0.001));
      node.fx = (node.fx ?? node.x ?? target.x) + dx * fraction;
      node.fy = (node.fy ?? node.y ?? target.y) + dy * fraction;
      node.x = node.fx;
      node.y = node.fy;
      const next = { ...nodePositionsRef.current, [target.id]: { x: node.x, y: node.y } };
      nodePositionsRef.current = next;
      setNodePositions(next);
      if (target.released && distance < 0.3) { stopNodeMotion(); return; }
      nodeFrame.current = requestAnimationFrame(step);
    };
    nodeFrame.current = requestAnimationFrame(step);
  }

  const zoomAtCenter = (factor: number) => {
    if (!size) return;
    const start = viewRef.current;
    const scale = (zoomTarget.current ?? start.scale) * factor;
    cancelZoom();
    const point = { x: size.width / 2, y: size.height / 2 };
    const target = zoomViewAt(start, point, scale);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { commitView(target); return; }
    zoomTarget.current = target.scale;
    const started = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, (now - started) / 240);
      const eased = 1 - (1 - progress) ** 3;
      commitView(zoomViewAt(start, point, start.scale + (target.scale - start.scale) * eased));
      if (progress < 1) zoomFrame.current = requestAnimationFrame(step);
      else { zoomFrame.current = null; zoomTarget.current = null; }
    };
    zoomFrame.current = requestAnimationFrame(step);
  };

  const endDrag = (event: PointerEvent<SVGSVGElement>) => {
    if (!pointers.current.delete(event.pointerId)) return;
    const drag = dragRef.current;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    const movedNodeId = drag?.type === "stage" ? drag.startingNodeId : drag?.moved ? drag.nodeId : undefined;
    if (movedNodeId !== undefined) {
      suppressNextNodeClickRef.current = movedNodeId;
      if (suppressClickTimerRef.current !== null) window.clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = window.setTimeout(() => {
        suppressNextNodeClickRef.current = null;
        suppressClickTimerRef.current = null;
      }, 0);
    }
    if (drag?.type === "node") {
      const controller = simulationRef.current;
      const forceNode = controller?.nodesById.get(drag.nodeId);
      if (forceNode && nodeTarget.current && graph) {
        const node = nodeById.get(drag.nodeId)!;
        const point = clampNodeToViewport({ x: forceNode.x!, y: forceNode.y!, bounds: graph.bounds,
          nodeRadius: graphNodeRadius(node), footprint: node.layout.footprint });
        nodeTarget.current = { id: drag.nodeId, ...point, released: true };
        startNodeMotion();
      } else if (forceNode) { forceNode.fx = null; forceNode.fy = null; }
      if (drag.moved && controller) {
        controller.simulation.alphaTarget(0).alpha(0.3).restart();
      }
    }
    const [rest] = [...pointers.current.entries()];
    setDrag(rest ? { type: "stage", pointerId: rest[0], startX: rest[1].x, startY: rest[1].y, origin: viewRef.current } : null);
  };

  const handleNodeClick = (event: MouseEvent<SVGGElement>, node: MemoryGraphNode) => {
    event.stopPropagation();
    if (pinched.current || suppressNextNodeClickRef.current === node.id) {
      suppressNextNodeClickRef.current = null;
      return;
    }
    focusWithoutPanning(event.currentTarget);
    selectMemoryNode(node.id);
  };

  return { zoomAtCenter, cancelZoom, drag, suppressNextNodeClickRef, handleStagePointerDown, handleNodePointerDown, handlePointerMove, endDrag, handleNodeClick };
}
