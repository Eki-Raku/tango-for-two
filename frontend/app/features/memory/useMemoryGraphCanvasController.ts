/**
 * 记忆图谱画布控制器（useMemoryGraphCanvasController）
 *
 * 职责：承载图谱状态与副作用——力导仿真、搜索、详情阅读、
 *       遗忘与来源读取，作为纯展示层 MemoryGraphCanvasView 的状态来源（scope）。
 *
 * 边界：只返回 scope（视图所需的一切），不直接渲染 DOM；共享类型与纯函数工具自
 *       memoryGraphCanvasShared 迁入，主文件 MemoryGraphCanvas 只负责组合本钩子与视图。
 *
 * 依赖方向：本模块只向下依赖 memoryGraphModel / memoryGraphPhysics / useMemoryGraphMotion，
 *           并以 type 形式引用共享类型；绝不反向 import 视图主文件，避免运行时环。
 * 指针和滚轮手势由 useMemoryGraphGestures 独立管理。
 */

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { MemoryAction, MemoryProvenance } from "~/lib/api";
import { currentMemoryScopeKey } from "~/stores/memoryStore";
import { isSystemMemoryTag, mergeMemoryTagEdits } from "./memoryTagPresentation";
import {
  buildMemoryGraph,
  remapNodePositionsForLayout,
  searchMemoryNodes,
  type MemoryGraph,
  type MemoryGraphNode,
  type MemoryGraphPositions,
} from "./memoryGraphModel";
import {
  createMemoryGraphSimulation,
  type MemoryGraphSimulationController,
} from "./memoryGraphPhysics";
import { useMemoryGraphGestures } from "./useMemoryGraphGestures";
import { useMemoryGraphMotion } from "./useMemoryGraphMotion";
import { useMemoryGraphTypography } from "./useMemoryGraphTypography";
import { useMemoryGraphPreview } from "./useMemoryGraphPreview";
import {
  splitTags,
  type GraphSize,
  type MemoryGraphCanvasProps,
  type ViewTransform,
} from "./memoryGraphCanvasShared";

export function useMemoryGraphCanvasController({
  shortTerm,
  longTerm,
  loading,
  readOnly = false,
  displayTimezone = "Asia/Shanghai",
  requestedMemoryId,
  onForget,
  onUpdate,
  onLoadProvenance,
  onSetMemoryAction,
}: MemoryGraphCanvasProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const typography = useMemoryGraphTypography(stageRef);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const detailTriggerRef = useRef<HTMLElement | SVGElement | null>(null);
  const skipNodeFocusRef = useRef(false);
  const simulationRef = useRef<MemoryGraphSimulationController | null>(null);
  const previousGraphRef = useRef<MemoryGraph | null>(null);
  const firstLayoutCompleteRef = useRef(false);
  const previousSizeRef = useRef<GraphSize | null>(null);
  const nodePositionsRef = useRef<MemoryGraphPositions>({});
  const selectedNodeIdRef = useRef<number | null>(null);
  const selectedOperationIdRef = useRef(0);
  const selectedSourceKeyRef = useRef("");
  const [size, setSize] = useState<GraphSize | null>(null);
  const [view, setView] = useState<ViewTransform>({ x: 0, y: 0, scale: 1 });
  const [nodePositions, setNodePositions] = useState<MemoryGraphPositions>({});
  const [layoutReady, setLayoutReady] = useState(false);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [retainedNode, setRetainedNode] = useState<MemoryGraphNode | null>(null);
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const editingSnapshotRef = useRef<{ id: number; revision?: string } | null>(null);
  const [summaryDraft, setSummaryDraft] = useState("");
  const [contentDraft, setContentDraft] = useState("");
  const [tagsDraft, setTagsDraft] = useState("");
  const [importanceDraft, setImportanceDraft] = useState(50);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [forgetConfirmOpen, setForgetConfirmOpen] = useState(false);
  const [provenance, setProvenance] = useState<MemoryProvenance | null>(null);
  const [provenanceError, setProvenanceError] = useState<"unavailable" | "failed" | null>(null);
  const [provenanceOpen, setProvenanceOpen] = useState(false);

  const selectMemoryNode = useCallback((nextId: number | null) => {
    if (selectedNodeIdRef.current !== nextId) {
      if (nextId !== null && typeof document !== "undefined") {
        const active = document.activeElement;
        if ((active instanceof HTMLElement || active instanceof SVGElement) && stageRef.current?.contains(active)) detailTriggerRef.current = active;
      }
      setEditing(false);
      setDetailOpen(false);
      setRetainedNode(null);
      setSummaryDraft("");
      setContentDraft("");
      setTagsDraft("");
      selectedNodeIdRef.current = nextId;
      selectedOperationIdRef.current += 1;
      setBusyAction(null);
      setForgetConfirmOpen(false);
      setProvenance(null);
      setProvenanceError(null);
      setProvenanceOpen(false);
    }
    setSelectedId(nextId);
  }, []);

  const focusWithoutPanning = useCallback((element: HTMLElement | SVGElement) => {
    skipNodeFocusRef.current = true;
    element.focus({ preventScroll: true });
    skipNodeFocusRef.current = false;
  }, []);

  useEffect(() => {
    const element = stageRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const box = entry.contentRect;
      const width = Math.max(1, Math.round(box.width));
      const height = Math.max(1, Math.round(box.height));
      setSize(current => current?.width === width && current.height === height ? current : { width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const graph = useMemo(() => {
    if (!size) return null;
    return buildMemoryGraph({ longTerm, shortTerm, width: size.width, height: size.height, typography });
  }, [longTerm, shortTerm, size, typography]);

  useLayoutEffect(() => {
    if (!graph || !size) return;
    if (graph.nodes.length === 0) firstLayoutCompleteRef.current = false;
    const prepareFirstLayout = !firstLayoutCompleteRef.current && graph.nodes.length > 0;
    setLayoutReady(!prepareFirstLayout);
    const positions = remapNodePositionsForLayout({
      nodes: graph.nodes,
      current: nodePositionsRef.current,
      previous: previousGraphRef.current,
      next: graph,
    });
    const previousCenter = previousGraphRef.current?.center || { x: size.width / 2, y: size.height / 2 };
    const previousSize = previousSizeRef.current || size;
    const viewportShift = { x: (size.width - previousSize.width) / 2, y: (size.height - previousSize.height) / 2 };
    setView((current) => ({ ...current, x: current.x + viewportShift.x + (previousCenter.x - graph.center.x) * current.scale,
      y: current.y + viewportShift.y + (previousCenter.y - graph.center.y) * current.scale }));
    previousSizeRef.current = size;
    previousGraphRef.current = graph;
    nodePositionsRef.current = positions;
    setNodePositions(positions);

    const controller = createMemoryGraphSimulation({
      graph,
      positions,
      prepareFirstLayout,
      onTick: (nextPositions) => {
        nodePositionsRef.current = nextPositions;
        setNodePositions(nextPositions);
        if (prepareFirstLayout && !firstLayoutCompleteRef.current) {
          firstLayoutCompleteRef.current = true;
          setLayoutReady(true);
        }
      },
    });
    simulationRef.current = controller;

    return controller.dispose;
  }, [graph, size]);

  const nodes = useMemo(
    () =>
      (graph?.nodes || []).map((node) => ({
        ...node,
        ...(nodePositions[node.id] || {}),
      })),
    [graph, nodePositions],
  );

  const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const selectedNode = selectedId
    ? nodeById.get(selectedId) ?? (detailOpen && retainedNode?.id === selectedId ? retainedNode : null)
    : null;
  useEffect(() => {
    if (!retainedNode) return;
    const invalidateRetained = (event: Event) => {
      const detail = (event as CustomEvent<{ roleId: number; kinds: string[] }>).detail;
      if (detail?.roleId === retainedNode.record.role_id && detail.kinds?.includes("timeline")) {
        setRetainedNode(null);
      }
    };
    window.addEventListener("t2-world-state-changed", invalidateRetained);
    return () => window.removeEventListener("t2-world-state-changed", invalidateRetained);
  }, [retainedNode]);
  const openedRequestRef = useRef<number | null>(null);
  useEffect(() => {
    if (!requestedMemoryId || openedRequestRef.current === requestedMemoryId || loading || !nodeById.has(requestedMemoryId)) return;
    if (selectedId !== requestedMemoryId) {
      selectMemoryNode(requestedMemoryId);
      return;
    }
    setDetailOpen(true);
    openedRequestRef.current = requestedMemoryId;
  }, [requestedMemoryId, selectedId, loading, nodeById, selectMemoryNode]);
  const preview = useMemoryGraphPreview({ selectedNode, size, view, stageRef });
  selectedSourceKeyRef.current = JSON.stringify([selectedNode?.id, selectedNode?.record.role_id,
    selectedNode?.record.lineage_id, selectedNode?.record.current_revision_id]);
  const selectedMetadata = selectedNode?.record.metadata ?? {};
  const searchResults = useMemo(() => searchMemoryNodes(nodes, query), [nodes, query]);
  const nodeCount = longTerm.length + shortTerm.length;
  const activeId = hoveredId ?? selectedId;
  const activeNeighborIds = useMemo(() => {
    if (!activeId || !graph) return new Set<number>();
    const ids = new Set<number>([activeId]);
    for (const edge of graph.edges) {
      if (edge.sourceId === activeId) ids.add(edge.targetId);
      if (edge.targetId === activeId) ids.add(edge.sourceId);
    }
    return ids;
  }, [activeId, graph]);

  useMemoryGraphMotion(stageRef, [nodeCount, graph?.fieldRadius ?? 0], [selectedId]);


  const syncDraftFromSelection = useEffectEvent(() => {
    if (!selectedNode) {
      editingSnapshotRef.current = null;
      setEditing(false);
      setDetailOpen(false);
      return;
    }
    if (editing && editingSnapshotRef.current?.id === selectedNode.id) return;
    editingSnapshotRef.current = editing
      ? { id: selectedNode.id, revision: selectedNode.record.current_revision_id }
      : null;
    setSummaryDraft(selectedNode.record.summary || selectedNode.record.title || "");
    setContentDraft(selectedNode.record.content || "");
    setTagsDraft(selectedNode.tags.filter((tag) => !isSystemMemoryTag(tag)).join("，"));
    setImportanceDraft(Math.round(selectedNode.importance * 100));
  });
  useEffect(() => { syncDraftFromSelection(); }, [
    editing,
    selectedNode?.id,
    selectedNode?.record.content,
    selectedNode?.record.importance,
    selectedNode?.record.tags,
    selectedNode?.record.title,
    selectedNode?.record.summary,
    selectedNode?.record.current_revision_id,
  ]);

  useEffect(() => {
    const currentNodeId = selectedNode?.id ?? null;
    if (selectedNodeIdRef.current !== currentNodeId) {
      selectedNodeIdRef.current = currentNodeId;
      selectedOperationIdRef.current += 1;
      setBusyAction(null);
      setForgetConfirmOpen(false);
    }
  }, [selectedNode?.id]);

  useEffect(() => {
    setProvenance(null);
    setProvenanceError(null);
    setProvenanceOpen(false);
    // 修订失效只取消来源读取，保存本身产生的新修订仍须正常完成编辑退出。
    setBusyAction((current) => current === "provenance" ? null : current);
  }, [selectedNode?.id, selectedNode?.record.lineage_id, selectedNode?.record.current_revision_id]);

  useEffect(() => () => {
    // 角色/世界切换卸载时使尚未完成的详情读取失效。
    selectedNodeIdRef.current = null;
    selectedOperationIdRef.current += 1;
  }, []);

  const resetView = () => {
    cancelZoom();
    setView({ x: (size?.width || 0) / 2 - (graph?.center.x || 0), y: (size?.height || 0) / 2 - (graph?.center.y || 0), scale: 1 });
    selectMemoryNode(null);
  };

  const locateNode = useCallback((node: MemoryGraphNode) => {
    if (!size) return;
    setView((current) => ({ ...current, x: size.width / 2 - (node.x + (node.layout.footprint.right - node.layout.footprint.left) / 2) * current.scale,
      y: size.height / 2 - node.y * current.scale }));
  }, [size]);

  const focusNode = useCallback(
    (node: MemoryGraphNode) => {
      if (!size) return;
      selectMemoryNode(node.id);
      setView((current) => ({
        ...current,
        x: size.width / 2 - node.x * current.scale,
        y: size.height / 2 - node.y * current.scale,
      }));
    },
    [selectMemoryNode, size],
  );

  const { zoomAtCenter, cancelZoom, drag, suppressNextNodeClickRef, handleStagePointerDown, handleNodePointerDown, handlePointerMove, endDrag, handleNodeClick } = useMemoryGraphGestures({ stageRef, size, view, setView, graph, nodeById, simulationRef, nodePositionsRef, setNodePositions, selectMemoryNode, focusWithoutPanning });

  const updateSelected = async () => {
    if (readOnly || !selectedNode || busyAction || !contentDraft.trim()) return;
    const isShared = selectedNode.record.metadata?.shared === true;
    const summaryChanged = summaryDraft !== (selectedNode.record.summary || selectedNode.record.title || "");
    if (!isShared && summaryChanged && (!summaryDraft.trim() || Array.from(summaryDraft.trim()).length > 40)) return;
    const memoryId = selectedNode.id;
    const operationId = selectedOperationIdRef.current;
    const isCurrentSelection = () =>
      selectedNodeIdRef.current === memoryId && selectedOperationIdRef.current === operationId;
    setBusyAction("update");
    try {
      await onUpdate(
        memoryId,
        isShared
          ? {
              expected_revision_id: editingSnapshotRef.current?.revision ?? selectedNode.record.current_revision_id,
              content: contentDraft,
            }
          : {
              expected_revision_id: editingSnapshotRef.current?.revision ?? selectedNode.record.current_revision_id,
              ...(summaryChanged ? { summary: summaryDraft.trim() } : {}),
              content: contentDraft,
              tags: mergeMemoryTagEdits(selectedNode.record.tags || [], splitTags(tagsDraft)),
              importance: importanceDraft / 100,
            },
      );
      if (isCurrentSelection()) setEditing(false);
    } catch {
      // 页面 store 已展示错误；冲突时保留草稿，允许用户重新读取后再编辑。
    } finally {
      if (isCurrentSelection()) setBusyAction(null);
    }
  };

  const forgetSelected = async () => {
    if (readOnly || !selectedNode || busyAction) return;
    const memoryId = selectedNode.id;
    const operationId = selectedOperationIdRef.current;
    const isCurrentSelection = () =>
      selectedNodeIdRef.current === memoryId && selectedOperationIdRef.current === operationId;
    setBusyAction("forget");
    try {
      await onForget(memoryId);
      if (isCurrentSelection()) {
        setForgetConfirmOpen(false);
        selectMemoryNode(null);
      }
    } catch {
      // 页面 store 已展示错误，失败时保留确认框。
    } finally {
      if (isCurrentSelection()) setBusyAction(null);
    }
  };

  const loadProvenanceSelected = async () => {
    if (!selectedNode) return;
    if (provenanceOpen) {
      setProvenanceOpen(false);
      return;
    }
    const memoryId = selectedNode.id;
    const operationId = selectedOperationIdRef.current;
    const sourceKey = selectedSourceKeyRef.current;
    const roleId = selectedNode.record.role_id || 0;
    const requestScope = currentMemoryScopeKey(roleId);
    const isCurrentSelection = () =>
      selectedNodeIdRef.current === memoryId && selectedOperationIdRef.current === operationId
      && selectedSourceKeyRef.current === sourceKey && currentMemoryScopeKey(roleId) === requestScope;
    setProvenanceError(null);
    setBusyAction("provenance");
    try {
      const result = await onLoadProvenance(memoryId);
      if (!isCurrentSelection()) return;
      setProvenance(result);
      setProvenanceOpen(true);
    } catch (error) {
      if (!isCurrentSelection()) return;
      setProvenanceError((error as { httpStatus?: number }).httpStatus === 404 ? "unavailable" : "failed");
      setProvenance(null);
      setProvenanceOpen(true);
    } finally {
      if (isCurrentSelection()) setBusyAction(null);
    }
  };

  const setMemoryActionSelected = async (action: MemoryAction, enabled: boolean) => {
    if (readOnly || !selectedNode || busyAction) return;
    const memoryId = selectedNode.id;
    const operationId = selectedOperationIdRef.current;
    const isCurrentSelection = () =>
      selectedNodeIdRef.current === memoryId && selectedOperationIdRef.current === operationId;
    setBusyAction(action);
    // 暂停或标错会从当前图谱移走节点，保留这次操作的详情供本人立即撤销。
    const hidesEntry = enabled && (action === "hide_from_continuity" || action === "mark_incorrect");
    const previous = retainedNode;
    if (hidesEntry) setRetainedNode(selectedNode);
    try {
      const updated = await onSetMemoryAction(memoryId, action, enabled);
      if (updated && isCurrentSelection()) {
        const hidden = updated.metadata?.continuity_hidden === true || updated.metadata?.user_marked_incorrect === true;
        setRetainedNode(hidden ? { ...selectedNode, record: { ...selectedNode.record, ...updated } } : null);
      }
    } catch {
      if (isCurrentSelection()) setRetainedNode(previous);
    } finally {
      if (isCurrentSelection()) setBusyAction(null);
    }
  };

  return { ...preview, readOnly, detailOpen, setDetailOpen, skipNodeFocusRef, focusWithoutPanning, typography, locateNode, loading: loading || !layoutReady, displayTimezone, stageRef, popoverRef, detailTriggerRef, suppressNextNodeClickRef, size, view, setView, drag, query, setQuery, selectedId, hoveredId, setHoveredId, editing, setEditing, summaryDraft, setSummaryDraft, contentDraft, setContentDraft, tagsDraft, setTagsDraft, importanceDraft, setImportanceDraft, busyAction, forgetConfirmOpen, setForgetConfirmOpen, provenanceError, provenance, provenanceOpen, selectMemoryNode, graph, nodes, nodeById, selectedNode, selectedMetadata, searchResults, nodeCount, activeId, activeNeighborIds, resetView, zoomAtCenter, focusNode, handleStagePointerDown, handleNodePointerDown, handlePointerMove, endDrag, handleNodeClick, updateSelected, forgetSelected, loadProvenanceSelected, setMemoryActionSelected };

}
