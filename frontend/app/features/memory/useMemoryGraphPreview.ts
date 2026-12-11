import { useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import type { GraphSize, ViewTransform } from "./memoryGraphCanvasShared";
import type { MemoryGraphNode } from "./memoryGraphModel";
import { clampMemoryPreview, placeMemoryPreview, type MemoryPreviewAnchor } from "./memoryGraphPreviewPosition";

type Props = {
  selectedNode: MemoryGraphNode | null;
  size: GraphSize | null;
  view: ViewTransform;
  stageRef: RefObject<HTMLDivElement | null>;
};

/** 气泡固定在选择时的屏幕快照，只有标题拖动、键盘移动或画布改尺寸改变锚点。 */
export function useMemoryGraphPreview({ selectedNode, size, view, stageRef }: Props) {
  const previewRef = useRef<HTMLDivElement>(null);
  const [previewAnchor, setPreviewAnchor] = useState<MemoryPreviewAnchor | null>(null);
  const cardSize = useRef<GraphSize>({ width: 352, height: 220 });
  const drag = useRef<{ pointerId: number; x: number; y: number; origin: MemoryPreviewAnchor } | null>(null);
  const selectionId = selectedNode?.id ?? null;
  const [previewBottom, setPreviewBottom] = useState<number>();

  useLayoutEffect(() => {
    const stage = stageRef.current;
    const controls = stage?.querySelector(".memory-graph-controls");
    if (!stage || !controls) { setPreviewBottom(undefined); return; }
    const measure = () => setPreviewBottom(controls.getBoundingClientRect().top - stage.getBoundingClientRect().top - 12);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(controls);
    return () => observer.disconnect();
  }, [stageRef, size?.width, size?.height]);

  const repositionPreview = useEffectEvent(() => {
    if (drag.current?.origin.memoryId !== selectionId) drag.current = null;
    if (!selectedNode || !size) { setPreviewAnchor(null); drag.current = null; return; }
    const card = { width: Math.min(cardSize.current.width, size.width - 24), height: Math.min(cardSize.current.height, size.height - 24) };
    setPreviewAnchor((current) => current?.memoryId === selectedNode.id
      ? clampMemoryPreview(current, size, card, previewBottom)
      : placeMemoryPreview(selectedNode.id, { x: selectedNode.x * view.scale + view.x, y: selectedNode.y * view.scale + view.y }, size, card, previewBottom));
  });
  // 画布继续运动时保留用户正在阅读的屏幕锚点。
  useLayoutEffect(() => { repositionPreview(); }, [selectionId, size?.width, size?.height, previewBottom]);

  useLayoutEffect(() => {
    const element = previewRef.current;
    if (!element || !size || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const box = element.getBoundingClientRect();
      cardSize.current = { width: box.width, height: box.height };
      setPreviewAnchor((current) => current ? clampMemoryPreview(current, size, cardSize.current, previewBottom) : null);
    };
    // 新卡片在绘制前完成定位，后续内容与尺寸变化再交给观察器。
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [previewAnchor?.memoryId, size, previewBottom]);

  const startPreviewDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !previewAnchor) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, origin: previewAnchor };
  };
  const movePreview = (event: PointerEvent<HTMLButtonElement>) => {
    const current = drag.current;
    const box = stageRef.current?.getBoundingClientRect();
    if (!current || current.origin.memoryId !== selectionId || current.pointerId !== event.pointerId || !box || !size) return;
    event.preventDefault();
    setPreviewAnchor(clampMemoryPreview({ ...current.origin,
      x: current.origin.x + (event.clientX - current.x) / box.width * 100,
      y: current.origin.y + (event.clientY - current.y) / box.height * 100 }, size, cardSize.current, previewBottom));
  };
  const endPreviewDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const movePreviewWithKeyboard = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!size || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? 24 : 8;
    const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
    const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
    setPreviewAnchor((current) => current ? clampMemoryPreview({ ...current,
      x: current.x + dx / size.width * 100, y: current.y + dy / size.height * 100 }, size, cardSize.current, previewBottom) : null);
  };

  return { previewRef, previewAnchor, previewMaxHeight: previewBottom === undefined ? undefined : Math.max(0, previewBottom - 12), startPreviewDrag, movePreview, endPreviewDrag, movePreviewWithKeyboard };
}
