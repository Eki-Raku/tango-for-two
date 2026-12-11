import { type DependencyList, type RefObject, useEffect } from "react";

const FIELD_SELECTOR = "[data-memory-field]";
const EDGE_SELECTOR = "[data-memory-edge]";
const NODE_SELECTOR = "[data-memory-node]";
const NODE_VISUAL_SELECTOR = "[data-memory-node-core]";
const NODE_HALO_SELECTOR = "[data-memory-node-halo]";
const SELECTED_HALO_SELECTOR = `${NODE_SELECTOR}[data-selected="true"] ${NODE_HALO_SELECTOR}`;

function clearOpacity(targets: NodeListOf<SVGElement>) {
  for (const el of targets) {
    el.style.removeProperty("opacity");
    el.style.removeProperty("strokeWidth");
  }
}

export function useMemoryGraphMotion(
  scope: RefObject<HTMLElement | null>,
  layoutDeps: DependencyList = [],
  selectionDeps: DependencyList = [],
): void {
  useEffect(() => {
    const root = scope.current;
    if (!root) return;

    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const running: Animation[] = [];
    const selector = [FIELD_SELECTOR, EDGE_SELECTOR, NODE_VISUAL_SELECTOR, NODE_HALO_SELECTOR].join(",");

    const cancelAll = () => {
      while (running.length > 0) running.pop()?.cancel();
      // 节点的 translate 由 d3-force 物理布局持有，不清除 transform。
      clearOpacity(root.querySelectorAll<SVGElement>(selector));
    };

    const run = () => {
      cancelAll();
      if (media?.matches) return;

      const fade = (targets: NodeListOf<SVGElement>, duration: number, stepDelay = 0) => {
        targets.forEach((el, index) => {
          if (typeof el.animate !== "function") return;
          running.push(
            el.animate(
              [{ opacity: 0 }, { opacity: 1 }],
              {
                duration,
                delay: stepDelay ? Math.min(index * stepDelay, 160) : 0,
                easing: "cubic-bezier(0.22, 1, 0.36, 1)",
                fill: "backwards",
              },
            ),
          );
        });
      };

      fade(root.querySelectorAll<SVGElement>(FIELD_SELECTOR), 320);
      fade(root.querySelectorAll<SVGElement>(EDGE_SELECTOR), 260, 8);
      // 只淡入圆点与星体核心，节点 <g> 位置由 React + d3-force 定位。
      fade(root.querySelectorAll<SVGElement>(NODE_VISUAL_SELECTOR), 260, 12);
    };

    run();
    const onMotionChange = () => run();
    media?.addEventListener?.("change", onMotionChange);

    return () => {
      media?.removeEventListener?.("change", onMotionChange);
      cancelAll();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, ...layoutDeps]);

  useEffect(() => {
    const root = scope.current;
    if (!root) return;

    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const running: Animation[] = [];

    const cancelAll = () => {
      while (running.length > 0) running.pop()?.cancel();
      clearOpacity(root.querySelectorAll<SVGElement>(SELECTED_HALO_SELECTOR));
    };

    const run = () => {
      cancelAll();
      if (media?.matches) return;
      for (const el of root.querySelectorAll<SVGElement>(SELECTED_HALO_SELECTOR)) {
        if (typeof el.animate !== "function") continue;
        running.push(
          el.animate(
            [
              { opacity: 0.12, strokeWidth: "0.9px" },
              { opacity: 0.5, strokeWidth: "1.8px" },
            ],
            { duration: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "backwards" },
          ),
        );
      }
    };

    run();
    const onMotionChange = () => run();
    media?.addEventListener?.("change", onMotionChange);

    return () => {
      media?.removeEventListener?.("change", onMotionChange);
      cancelAll();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, ...selectionDeps]);
}
