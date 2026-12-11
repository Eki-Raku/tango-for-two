import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent, RefObject } from "react";

import {
  CAMERA_DRAG_SLOP_MOUSE,
  CAMERA_DRAG_SLOP_TOUCH,
  CAMERA_KEY_STEP,
  CAMERA_RECENTER_MS,
  ORIGIN_CAMERA,
  recenterStep,
  zoomAt,
  type Camera,
} from "./memoryCanvasGeometry";

type Point = { x: number; y: number };
type Drag = { sx: number; sy: number; cx: number; cy: number; slop: number };
type Pinch = { d: number; s: number; x: number; y: number };

/** 拖动起点落在这些元素上时不接管指针，交给按钮和输入框自己处理。 */
const INTERACTIVE_SELECTOR = "button:not(.workshop-memory-card-select),input,textarea,.workshop-memory-editor,.workshop-memory-delete-confirm";

/**
 * 记忆画布镜头（G-V1、G-V3、G-V4）：transform 平移缩放，不使用 overflow 滚动。
 * - 一指或鼠标拖动平移，超过阈值（鼠标 5px / 触屏 8px）才算拖动，否则保留为点击；
 * - 两指捏合、Ctrl + 滚轮缩放，触控板双指滑动平移；
 * - 方向键平移，C 回到中心（420ms 缓出），+ / - 缩放。
 */
export function useMemoryCamera(viewportRef: RefObject<HTMLDivElement | null>, enabled: boolean) {
  const [camera, setCamera] = useState<Camera>(ORIGIN_CAMERA);
  const [dragging, setDragging] = useState(false);
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const pointersRef = useRef(new Map<number, Point>());
  const dragRef = useRef<Drag | null>(null);
  const pinchRef = useRef<Pinch | null>(null);
  const movedRef = useRef(false);
  const suppressClickRef = useRef(false);
  const frameRef = useRef(0);

  /** 停止正在进行的回中动画，再写入新镜头。 */
  const commit = useCallback((next: Camera) => {
    if (frameRef.current) cancelAnimationFrame(frameRef.current);
    frameRef.current = 0;
    cameraRef.current = next;
    setCamera(next);
  }, []);

  /** 把屏幕坐标换算成相对视口中心的偏移。 */
  const centreOffset = useCallback((clientX: number, clientY: number): Point => {
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: clientX - rect.left - rect.width / 2, y: clientY - rect.top - rect.height / 2 };
  }, [viewportRef]);

  /** 屏幕坐标 → 世界坐标，用于右键新增卡片的落点。 */
  const toWorld = useCallback((clientX: number, clientY: number): Point => {
    const offset = centreOffset(clientX, clientY);
    const cam = cameraRef.current;
    return { x: (offset.x - cam.x) / cam.s, y: (offset.y - cam.y) / cam.s };
  }, [centreOffset]);

  /** 以视口中心为锚按倍数缩放。 */
  const zoomBy = useCallback((factor: number) => {
    const cam = cameraRef.current;
    commit(zoomAt(cam, 0, 0, cam.s * factor));
  }, [commit]);

  /** 回到原点和 100%；减少动态效果时瞬时完成（G-M7）。 */
  const recenter = useCallback(() => {
    const from = cameraRef.current;
    const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced) { commit({ ...ORIGIN_CAMERA }); return; }
    if (frameRef.current) cancelAnimationFrame(frameRef.current);
    const start = performance.now();
    const step = (now: number) => {
      const next = recenterStep(from, (now - start) / CAMERA_RECENTER_MS);
      cameraRef.current = next;
      setCamera(next);
      frameRef.current = now - start < CAMERA_RECENTER_MS ? requestAnimationFrame(step) : 0;
    };
    frameRef.current = requestAnimationFrame(step);
  }, [commit]);

  useEffect(() => () => { if (frameRef.current) cancelAnimationFrame(frameRef.current); }, []);

  // 滚轮需要 passive: false 才能阻止页面滚动，只能手动挂监听。
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !enabled) return;
    const onWheel = (event: WheelEvent) => {
      if ((event.target as HTMLElement).closest(INTERACTIVE_SELECTOR)) return;
      event.preventDefault();
      const cam = cameraRef.current;
      if (event.ctrlKey) {
        const offset = centreOffset(event.clientX, event.clientY);
        commit(zoomAt(cam, offset.x, offset.y, cam.s * Math.exp(-event.deltaY * 0.01)));
      } else {
        commit({ ...cam, x: cam.x - event.deltaX, y: cam.y - event.deltaY });
      }
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [enabled, viewportRef, centreOffset, commit]);

  /** 两个指针的中点与距离。 */
  function pinchMid(): Pinch {
    const [a, b] = [...pointersRef.current.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y), s: cameraRef.current.s };
  }

  /** 按下：记录指针；第二根手指进入时切换为捏合。 */
  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if ((event.target as HTMLElement).closest(INTERACTIVE_SELECTOR)) return;
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const cam = cameraRef.current;
    if (pointersRef.current.size === 1) {
      movedRef.current = false;
      const slop = event.pointerType === "touch" ? CAMERA_DRAG_SLOP_TOUCH : CAMERA_DRAG_SLOP_MOUSE;
      dragRef.current = { sx: event.clientX, sy: event.clientY, cx: cam.x, cy: cam.y, slop };
    }
    if (pointersRef.current.size === 2) {
      pinchRef.current = pinchMid();
      movedRef.current = true;
      dragRef.current = null;
    }
  }

  /** 移动：捏合缩放，或超过阈值后平移。 */
  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!pointersRef.current.has(event.pointerId)) return;
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const pinch = pinchRef.current;
    if (pinch && pointersRef.current.size >= 2) {
      const mid = pinchMid();
      const cam = cameraRef.current;
      const panned = { ...cam, x: cam.x + mid.x - pinch.x, y: cam.y + mid.y - pinch.y };
      pinch.x = mid.x;
      pinch.y = mid.y;
      const offset = centreOffset(mid.x, mid.y);
      commit(zoomAt(panned, offset.x, offset.y, pinch.s * (mid.d / pinch.d)));
      return;
    }
    const drag = dragRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.sx;
    const dy = event.clientY - drag.sy;
    if (event.pointerType === "touch" && !movedRef.current && Math.abs(dy) > Math.abs(dx)) return;
    if (!movedRef.current && Math.hypot(dx, dy) < drag.slop) return;
    if (!movedRef.current) {
      movedRef.current = true;
      viewportRef.current?.setPointerCapture(event.pointerId);
      setDragging(true);
    }
    commit({ ...cameraRef.current, x: drag.cx + dx, y: event.pointerType === "touch" ? drag.cy : drag.cy + dy });
  }

  /** 抬起：捏合剩一指时从当前位置继续拖动；全部抬起后，拖动过就吞掉随后的点击。 */
  function onPointerEnd(event: PointerEvent<HTMLDivElement>) {
    if (!pointersRef.current.delete(event.pointerId)) return;
    if (viewportRef.current?.hasPointerCapture(event.pointerId)) viewportRef.current.releasePointerCapture(event.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    const cam = cameraRef.current;
    if (pointersRef.current.size === 1) {
      const [rest] = [...pointersRef.current.values()];
      dragRef.current = { sx: rest.x, sy: rest.y, cx: cam.x, cy: cam.y, slop: 0 };
    }
    if (pointersRef.current.size === 0) {
      dragRef.current = null;
      setDragging(false);
      if (movedRef.current) {
        suppressClickRef.current = true;
        window.setTimeout(() => { suppressClickRef.current = false; }, 0);
      }
      movedRef.current = false;
    }
  }

  /** 键盘：方向键平移，C 回中，+ / - 缩放；输入框内不拦截。 */
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest("input,textarea")) return;
    const pan: Record<string, Point> = {
      ArrowLeft: { x: CAMERA_KEY_STEP, y: 0 },
      ArrowRight: { x: -CAMERA_KEY_STEP, y: 0 },
      ArrowUp: { x: 0, y: CAMERA_KEY_STEP },
      ArrowDown: { x: 0, y: -CAMERA_KEY_STEP },
    };
    const delta = pan[event.key];
    if (delta) {
      event.preventDefault();
      const cam = cameraRef.current;
      commit({ ...cam, x: cam.x + delta.x, y: cam.y + delta.y });
    } else if (event.key === "c" || event.key === "C") {
      event.preventDefault();
      recenter();
    } else if (event.key === "+" || event.key === "=" || event.key === "-") {
      event.preventDefault();
      zoomBy(event.key === "-" ? 0.85 : 1.18);
    }
  }

  return {
    focusRect: (rect: { x: number; y: number; w: number; h: number }) => commit({ x: -rect.x - rect.w / 2, y: -rect.y - rect.h / 2, s: 1 }),
    camera,
    dragging,
    suppressClickRef,
    toWorld,
    recenter,
    zoomBy,
    viewportHandlers: { onPointerDown, onPointerMove, onPointerUp: onPointerEnd, onPointerCancel: onPointerEnd, onKeyDown },
  };
}
