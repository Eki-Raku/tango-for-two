import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { readApiSource } from "../../../helpers/apiSourceForTests.mjs";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";


const memoryPageSource = readSourceFamily(new URL("../../../../app/pages/Memory/Memory.tsx", import.meta.url), "utf8");
const graphPath = new URL("../../../../app/features/memory/MemoryGraphCanvas.tsx", import.meta.url);
const physicsPath = new URL("../../../../app/features/memory/memoryGraphPhysics.ts", import.meta.url);
const motionPath = new URL("../../../../app/features/memory/useMemoryGraphMotion.ts", import.meta.url);
const graphSource = existsSync(graphPath) ? readSourceFamily(graphPath, "utf8").replace(/\r\n/g, "\n") : "";
const modelSource = readSourceFamily(new URL("../../../../app/features/memory/memoryGraphModel.ts", import.meta.url), "utf8");
const physicsSource = existsSync(physicsPath) ? readSourceFamily(physicsPath, "utf8") : "";
const motionSource = existsSync(motionPath) ? readSourceFamily(motionPath, "utf8") : "";
const storeSource = readSourceFamily(new URL("../../../../app/stores/memoryStore.ts", import.meta.url), "utf8");
const apiSource = readApiSource();

test("memory page uses the immersive graph instead of the timeline lanes", () => {
  assert.match(memoryPageSource, /MemoryGraphCanvas/);
  assert.doesNotMatch(memoryPageSource, /TimelineLegend/);
  assert.doesNotMatch(memoryPageSource, /TimelineLane/);
  assert.doesNotMatch(memoryPageSource, /时间轴/);
  assert.doesNotMatch(memoryPageSource, /PageHero/);
  assert.match(memoryPageSource, /<h1 className="sr-only">记忆<\/h1>/);
  assert.doesNotMatch(memoryPageSource, /MemoryDiaryNavigation/);
  const layout = readFileSync(new URL("../../../../app/components/layout/MainLayout.tsx", import.meta.url), "utf8");
  assert.match(layout, /<MemoryDiaryNavigation \/>/);
  assert.doesNotMatch(memoryPageSource, /stats=\{\[/);
});

test("memory graph excludes diary nodes and keeps the diary page separate", () => {
  assert.match(memoryPageSource, /longTerm/);
  assert.match(memoryPageSource, /shortTerm/);
  assert.doesNotMatch(graphSource, /diaryItems|diaryNodes|memory_type === "diary"/);
  assert.match(modelSource, /diaryIgnored/);
});

test("memory graph exposes pan zoom drag search and reset affordances", () => {
  assert.ok(graphSource, "MemoryGraphCanvas.tsx should exist");
  assert.match(graphSource, /addEventListener\("wheel", handleWheel, \{ passive: false \}\)/);
  assert.match(graphSource, /onPointerDown=\{handleStagePointerDown\}/);
  assert.match(graphSource, /handleNodePointerDown/);
  assert.match(graphSource, /重置视角/);
  assert.match(graphSource, /搜索记忆/);
  assert.match(graphSource, /聚焦/);
});

test("memory graph waits for the real canvas measurement before creating its layout", () => {
  assert.match(graphSource, /useState<GraphSize \| null>\(null\)/);
  assert.match(graphSource, /if \(!size\) return null/);
  assert.doesNotMatch(graphSource, /DEFAULT_SIZE/);
  assert.match(modelSource, /remapNodePositionsForLayout/);
});

test("memory graph reheats a d3 force simulation so linked nodes follow a dragged node", () => {
  assert.match(physicsSource, /from "d3-force"/);
  assert.match(physicsSource, /forceLink/);
  assert.match(physicsSource, /forceManyBody/);
  assert.match(physicsSource, /memoryFootprintForce/);
  assert.match(physicsSource, /forceCenter/);
  assert.doesNotMatch(physicsSource, /forceRadial/);
  assert.doesNotMatch(physicsSource, /longSub/);
  assert.doesNotMatch(physicsSource, /shortSub/);
  assert.doesNotMatch(physicsSource, /buildSubSimulation/);
  assert.match(graphSource, /alphaTarget/);
  assert.match(graphSource, /\.restart\(\)/);
  assert.match(graphSource, /\.fx =/);
  assert.match(graphSource, /\.fy =/);
});

test("memory graph uses one unified simulation for long and short memory nodes", () => {
  assert.match(physicsSource, /forceCenter/);
  assert.match(physicsSource, /nodesById/);
  assert.doesNotMatch(physicsSource, /longSub|shortSub|buildSubSimulation/);
  assert.doesNotMatch(graphSource, /subForNode/);
});

test("memory graph only reheats the simulation on real drag movement, not on pure click", () => {
  const pointerDownBlock = graphSource.match(/const handleNodePointerDown[\s\S]*?\n  \};/)?.[0] || "";
  assert.doesNotMatch(pointerDownBlock, /alphaTarget/);
  assert.doesNotMatch(pointerDownBlock, /\.restart/);
  assert.match(graphSource, /simulationRef\.current\?\.nodesById/);
  assert.match(graphSource, /alphaTarget\(0\.25\)/);
  assert.match(graphSource, /alphaTarget\(0\)/);
});

test("memory graph uses long and short node semantics", () => {
  assert.match(graphSource, /长期记忆/);
  assert.match(graphSource, /短期记忆/);
  assert.doesNotMatch(graphSource, /data-memory-boundary/);
  assert.doesNotMatch(graphSource, /memoryBoundary/);
  assert.doesNotMatch(graphSource, /strokeDasharray/);
  assert.match(graphSource, /kind === "long_term"/);
  assert.match(graphSource, /kind === "short_term"/);
  assert.match(graphSource, /memory-node-long/);
  assert.match(graphSource, /memory-node-short/);
  assert.doesNotMatch(graphSource, /hsl\(158/);
});

test("memory graph supports correction and confirmed forgetting without exposing technical archive language", () => {
  assert.match(graphSource, /纠正记忆/);
  assert.match(graphSource, /让 TA 忘记这件事/);
  assert.match(graphSource, /记忆正文/);
  assert.match(graphSource, /contentDraft/);
  assert.match(graphSource, /ThemedDialog/);
  assert.match(graphSource, /确认永久遗忘/);
  assert.match(graphSource, /当前角色的全部时间线/);
  assert.match(memoryPageSource, /forgetMemory/);
  assert.match(storeSource, /forgetMemory/);
  assert.match(apiSource, /\/memory\/forget-entry/);
  assert.doesNotMatch(graphSource, />归档<|Archive/);
});

test("memory graph uses floating tools without a separate layout header", () => {
  assert.doesNotMatch(memoryPageSource, /pt-\[56px\]/);
  assert.doesNotMatch(memoryPageSource, /整理记忆/);
  assert.doesNotMatch(memoryPageSource, /RefreshCw/);
  assert.doesNotMatch(memoryPageSource, /syncMemory/);
  assert.match(memoryPageSource, /memory-floating-toolbar/);
  assert.match(graphSource, /memory-graph-controls/);
});

test("memory graph uses one visual search input surface", () => {
  assert.match(graphSource, /memory-search-field/);
  assert.match(graphSource, /aria-label="搜索记忆"/);
  assert.doesNotMatch(graphSource, /rounded-2xl border border-white\/55 bg-background\/72 p-2/);
});

test("memory graph keeps the canvas free of explanatory ring labels and supports outside close", () => {
  assert.doesNotMatch(graphSource, /graph\.boundaryRadius \* 0\.58/);
  assert.doesNotMatch(graphSource, /graph\.shortRadius - graph\.boundaryRadius/);
  assert.doesNotMatch(graphSource, /虚线环为分界/);
  assert.doesNotMatch(graphSource, /data-memory-boundary/);
  assert.match(graphSource, /aria-label="记忆总数"/);
  assert.match(graphSource, /popoverRef/);
  assert.match(graphSource, /<Sheet open=/);
  assert.match(graphSource, /onOpenChange=/);
});

test("memory page transition wrappers preserve the full-height flex chain", () => {
  const transitionWrappers = memoryPageSource.match(
    /<motion\.div[\s\S]*?className="(?:memory-view-content )?flex min-h-0 flex-1 flex-col"/g,
  ) ?? [];
  assert.equal(
    transitionWrappers.length,
    2,
    "both loading and content transitions must remain flex children so the graph does not leave a blank lower panel",
  );
});

test("memory preview keeps a separate explicit full-detail sheet", () => {
  assert.match(graphSource, /MemoryNodePreview/);
  assert.match(graphSource, /data-popover-drag-handle/);
  assert.match(graphSource, /data-preview-open-detail/);
  assert.match(graphSource, /open=\{detailOpen && Boolean\(selectedNode\)\}/);
  assert.match(graphSource, /MemoryDetailSheet/);
  assert.match(graphSource, /onCloseAutoFocus/);
  assert.match(graphSource, /aria-label="关闭记忆详情"/);
  assert.match(graphSource, /aria-label="记忆正文与来源"/);
});

test("dragged graph nodes release back into the force layout after pointer up", () => {
  assert.match(graphSource, /nodeTarget\.current =/);
  assert.match(graphSource, /requestAnimationFrame\(step\)/);
  assert.match(graphSource, /released: true/);
  assert.match(graphSource, /forceNode\.fx = null/);
  assert.match(graphSource, /forceNode\.fy = null/);
  assert.match(graphSource, /suppressNextNodeClickRef/);
});

test("dragging a memory node does not open the detail popover until a real click", () => {
  const pointerDownBlock = graphSource.match(/const handleNodePointerDown[\s\S]*?;\n  \};/)?.[0] || "";
  assert.ok(pointerDownBlock.includes("setDrag"), "node pointer down should begin drag tracking");
  assert.doesNotMatch(pointerDownBlock, /setSelectedId\(node\.id\)/);
  assert.match(graphSource, /handleNodeClick/);
  assert.match(graphSource, /selectMemoryNode\(node\.id\)/);
  assert.match(graphSource, /NODE_DRAG_CLICK_THRESHOLD/);
});

test("memory graph uses a scoped WAAPI motion hook for node and edge interactions", () => {
  assert.match(graphSource, /useMemoryGraphMotion/);
  assert.match(graphSource, /data-memory-node/);
  assert.match(graphSource, /data-memory-node-halo/);
  assert.match(graphSource, /data-memory-edge/);
  assert.match(graphSource, /data-memory-field/);
});

test("memory graph highlights hovered and selected neighbor relationships", () => {
  assert.match(graphSource, /hoveredId/);
  assert.match(graphSource, /activeNeighborIds/);
  assert.match(graphSource, /onPointerEnter/);
  assert.match(graphSource, /onPointerLeave/);
  assert.match(graphSource, /data-active-neighbor/);
  assert.match(graphSource, /data-dimmed/);
});

test("selecting a memory node does not replay the whole graph intro animation", () => {
  assert.doesNotMatch(graphSource, /useMemoryGraphMotion\(stageRef,\s*\[selectedId/);
  assert.match(motionSource, /selectionDeps/);
  assert.match(motionSource, /SELECTED_HALO_SELECTOR/);
});

test("memory graph motion uses WAAPI without GSAP or overriding node transforms", () => {
  assert.doesNotMatch(motionSource, /gsap/);
  assert.match(motionSource, /el\.animate\(/);
  assert.match(motionSource, /prefers-reduced-motion/);
});

test("memory graph surfaces inherit Game theme tokens", () => {
  assert.match(graphSource, /className="memory-graph-stage"/);
  assert.match(graphSource, /var\(--memory-edge/);
  assert.match(graphSource, /var\(--t2-ink/);
  assert.match(graphSource, /surface-float/);
  assert.doesNotMatch(graphSource, /dark:bg-neutral/);
  assert.doesNotMatch(graphSource, /dark:border-white/);
});
