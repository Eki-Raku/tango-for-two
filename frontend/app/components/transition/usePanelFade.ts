import { useEffect, useRef, type RefObject } from "react";

const reduced = () =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** 详情面板切换微淡入（WAAPI，尊重减少动态效果偏好）；可选第 3 参为目标子元素选择器。 */
export function usePanelFade(ref: RefObject<HTMLElement | null>, active: unknown, selector?: string) {
  const seen = useRef(active);

  useEffect(() => {
    if (seen.current === active) return;
    seen.current = active;
    const root = ref.current;
    if (!root || reduced()) return;
    const targets = selector ? Array.from(root.querySelectorAll<HTMLElement>(selector)) : [root];
    const running: Animation[] = [];
    for (const el of targets) {
      if (typeof el.animate !== "function") continue;
      running.push(
        el.animate(
          [{ opacity: 0.35 }, { opacity: 1 }],
          { duration: 140, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "none" },
        ),
      );
    }
    return () => {
      while (running.length > 0) running.pop()?.cancel();
    };
  }, [ref, active, selector]);
}
