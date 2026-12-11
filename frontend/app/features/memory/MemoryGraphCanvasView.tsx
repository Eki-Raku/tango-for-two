import {
  Minus,
  Plus,
  RotateCcw,
} from "lucide-react";
import { T2Button } from "~/components/ui/t2-button";
import { EmptyStateIllustration } from "~/components/illustrations/EmptyState";
import { useId, useState } from "react";
import { MemoryGraphSearch } from "./MemoryGraphSearch";
import { MemoryDetailSheet } from "./MemoryDetailSheet";
import { MemoryNodePreview } from "./MemoryNodePreview";
import { graphNodeRadius, type MemoryGraphNode } from "./memoryGraphModel";
import type { MemoryGraphCanvasViewScope } from "./MemoryGraphCanvas";
import {
  handleMemoryNodeKeyboardActivation,
  memoryKindLabel,
} from "./memoryGraphCanvasShared";

const nodeDirections: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

function nearbyNode(nodes: MemoryGraphNode[], from: MemoryGraphNode, [x, y]: [number, number]) {
  let closest: MemoryGraphNode | undefined;
  let best = Infinity;
  for (const node of nodes) {
    const dx = node.x - from.x;
    const dy = node.y - from.y;
    const forward = dx * x + dy * y;
    if (forward <= 0) continue;
    const score = (dx ** 2 + dy ** 2) / forward;
    if (score < best) { closest = node; best = score; }
  }
  return closest;
}

export function MemoryGraphCanvasView({ scope }: { scope: MemoryGraphCanvasViewScope }) {
  const { loading, stageRef, suppressNextNodeClickRef, size, view, zoomAtCenter, drag, selectedId, setHoveredId, selectMemoryNode, graph, nodes, nodeById, nodeCount, activeId, activeNeighborIds, resetView, handleStagePointerDown, handleNodePointerDown, handlePointerMove, endDrag, handleNodeClick } = scope;
  const labelOpacity = Math.max(0, Math.min(1, (view.scale - 0.6) / 0.2));
  const labelsHidden = view.scale <= 0.6;
  const keyboardHintId = useId();
  const [focusedNodeId, setFocusedNodeId] = useState<number | null>(null);
  const tabNodeId = focusedNodeId !== null && nodeById.has(focusedNodeId) ? focusedNodeId : nodes[0]?.id;
  return (
    <section
      ref={stageRef}
      className="memory-graph-stage"
      aria-label="记忆关系图谱"
      tabIndex={-1}
    >
      <MemoryGraphSearch scope={scope} />

      <div className="memory-graph-controls">
        <T2Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => zoomAtCenter(1.15)}
          aria-label="放大"
          title="放大"
          className="memory-graph-control"
        >
          <Plus className="size-[16px]" />
        </T2Button>
        <T2Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => zoomAtCenter(1 / 1.15)}
          aria-label="缩小"
          title="缩小"
          className="memory-graph-control"
        >
          <Minus className="size-[16px]" />
        </T2Button>
        <T2Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={resetView}
          aria-label="重置视角"
          title="重置视角"
          className="memory-graph-control"
        >
          <RotateCcw className="size-[16px]" />
        </T2Button>
      </div>

      <div
        aria-label="记忆总数"
        className="sr-only"
      >
        图中 {nodeCount} 条当前记忆
      </div>

      <div className="memory-graph-legend" aria-label="记忆类型图例">
        <span><i data-kind="long" aria-hidden="true" />长期</span>
        <span><i data-kind="short" aria-hidden="true" />短期</span>
      </div>
      <p id={keyboardHintId} className="sr-only">用方向键切换节点，按回车或空格打开预览。</p>

      {loading || !size || !graph ? (
        <div className="absolute inset-0 grid place-items-center">
          <div className="grid gap-4 text-center text-sm text-muted-foreground">
            <div className="mx-auto size-10 border-2 border-[var(--t2-line)] border-t-[var(--t2-ink)] animate-spin" />
            正在加载记忆图谱
          </div>
        </div>
      ) : nodes.length === 0 ? (
        <div className="absolute inset-0 grid place-items-center px-6 text-center">
          <div className="surface-float flex max-w-sm flex-col items-center px-6 py-7">
            <EmptyStateIllustration type="empty-memory" width={212} className="mb-3" />
            <p className="font-display text-lg text-foreground">还没有当前有效记忆</p>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              已停用的记忆可在“历史记录”中查看。
            </p>
          </div>
        </div>
      ) : (
        <svg
          className="relative z-10 h-full w-full cursor-grab touch-none select-none active:cursor-grabbing min-h-0"
          viewBox={`0 0 ${size.width} ${size.height}`}
          data-memory-canvas
          onPointerDown={handleStagePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
          role="group"
          aria-label="短期和长期记忆的关系图谱"
          aria-describedby={keyboardHintId}
        >
          <defs>
            <radialGradient id="memoryGraphField" cx="50%" cy="47%" r="62%">
              <stop offset="0%" stopColor="var(--memory-field-core)" stopOpacity="0.2" />
              <stop offset="62%" stopColor="var(--memory-field-core)" stopOpacity="0.07" />
              <stop offset="100%" stopColor="var(--memory-field-core)" stopOpacity="0" />
            </radialGradient>
          </defs>
          <rect data-memory-field width={size.width} height={size.height} fill="url(#memoryGraphField)" />
          <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
            <g>
              {graph.edges.map((edge) => {
                const source = nodeById.get(edge.sourceId);
                const target = nodeById.get(edge.targetId);
                if (!source || !target) return null;
                const active = activeId === source.id || activeId === target.id;
                const dimmed = Boolean(activeId) && !active;
                const sourceLink = edge.tags.includes("source");
                return (
                  <line
                    key={edge.id}
                    data-memory-edge
                    data-edge-kind={sourceLink ? "source" : "tag"}
                    data-active-neighbor={active ? "true" : "false"}
                    data-dimmed={dimmed ? "true" : "false"}
                    data-source-id={source.id}
                    data-target-id={target.id}
                    x1={source.x}
                    y1={source.y}
                    x2={target.x}
                    y2={target.y}
                    stroke={active ? "var(--memory-edge-active)" : "var(--memory-edge)"}
                    strokeOpacity={active ? 0.85 : dimmed ? 0.08 : sourceLink ? 0.5 : 0.3}
                    strokeWidth={active ? 1.8 : sourceLink ? 1.2 : 1}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
            </g>

            <g>
              {nodes.map((node) => {
                const radius = graphNodeRadius(node);
                const labelLines = node.layout.lines;
                const selected = selectedId === node.id;
                const activeNeighbor = activeNeighborIds.has(node.id);
                const dimmed = Boolean(activeId) && !activeNeighbor;
                return (
                  <g
                    key={node.id}
                    transform={`translate(${node.x} ${node.y})`}
                    data-memory-node
                    data-node-kind={node.kind}
                    data-node-id={node.id}
                    data-selected={selected ? "true" : "false"}
                    data-active-neighbor={activeNeighbor ? "true" : "false"}
                    data-dimmed={dimmed ? "true" : "false"}
                    className={`group cursor-pointer focus:outline-none ${
                      node.kind === "long_term" ? "memory-node-long" : "memory-node-short"
                    }`}
                    opacity={dimmed ? 0.45 : 1}
                    tabIndex={tabNodeId === node.id ? 0 : -1}
                    role="button"
                    aria-pressed={selected}
                    aria-label={`预览${memoryKindLabel(node.kind)}：${node.label}`}
                    aria-expanded={selected}
                    onPointerEnter={() => setHoveredId(node.id)}
                    onPointerLeave={() => setHoveredId((current) => (current === node.id ? null : current))}
                    onFocus={() => { setFocusedNodeId(node.id); setHoveredId(node.id); if (!scope.skipNodeFocusRef.current) scope.locateNode(node); }}
                    onBlur={() => setHoveredId((current) => (current === node.id ? null : current))}
                    onPointerDown={(event) => handleNodePointerDown(event, node)}
                    onClick={(event) => handleNodeClick(event, node)}
                    onKeyDown={(event) => {
                      const direction = Object.hasOwn(nodeDirections, event.key) ? nodeDirections[event.key] : undefined;
                      if (direction) {
                        event.preventDefault();
                        const next = nearbyNode(nodes, node, direction);
                        if (next) stageRef.current?.querySelector<SVGGElement>(`[data-node-id="${next.id}"]`)?.focus({ preventScroll: true });
                        return;
                      }
                      handleMemoryNodeKeyboardActivation(event, drag?.type === "node" || suppressNextNodeClickRef.current === node.id, () => {
                        selectMemoryNode(node.id);
                        requestAnimationFrame(() => scope.previewRef.current?.querySelector<HTMLButtonElement>("[data-preview-open-detail]")?.focus({ preventScroll: true }));
                      });
                    }}
                  >
                    {labelsHidden ? <circle data-memory-node-hit cx={0} cy={0} r={Math.max(22, radius + 8)} fill="transparent" /> : <rect data-memory-node-hit
                      x={-node.layout.footprint.left} y={-node.layout.footprint.top}
                      width={node.layout.footprint.left + node.layout.footprint.right}
                      height={node.layout.footprint.top + node.layout.footprint.bottom} fill="transparent" />}
                    <circle
                      data-memory-node-focus
                      className="pointer-events-none opacity-0 transition-opacity group-focus-visible:opacity-100 motion-reduce:transition-none"
                      cx={0}
                      cy={0}
                      r={radius + 9}
                      fill="none"
                      stroke="var(--ring)"
                      strokeWidth={2.4}
                    />
                    <circle
                      data-memory-node-halo
                      cx={0}
                      cy={0}
                      r={radius + (selected || activeNeighbor ? 8 : node.kind === "long_term" ? 6 : 3)}
                      fill="none"
                      stroke="var(--memory-node-halo)"
                      strokeOpacity={selected ? 0.58 : activeNeighbor ? 0.3 : 0.12}
                      strokeWidth={selected ? 1.7 : activeNeighbor ? 1.1 : 0.8}
                    />
                    <circle
                      data-memory-node-core
                      cx={0}
                      cy={0}
                      r={radius}
                      fill={node.kind === "long_term" ? "currentColor" : "none"}
                      stroke="currentColor"
                      strokeWidth={node.kind === "short_term" ? 1.6 : 0.8}
                    />
                    <text x={15} y={0}
                      opacity={labelOpacity} visibility={labelsHidden ? "hidden" : "visible"}
                      dominantBaseline="central" style={{ fontSize: node.layout.fontSize, fontFamily: scope.typography.fontFamily }}
                      className="memory-node-label pointer-events-none font-medium" fill="var(--t2-ink)">
                      {labelLines.map((line, index) => <tspan key={index} x={15}
                        y={(index - (labelLines.length - 1) / 2) * node.layout.lineHeight}>{line}</tspan>)}
                    </text>
                  </g>
                );
              })}
            </g>
          </g>
        </svg>
      )}

      <MemoryNodePreview scope={scope} />
      <MemoryDetailSheet scope={scope} />
    </section>
  );
}
