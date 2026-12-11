import { type DependencyList, type RefObject, useEffect } from "react";

export type WorkflowMotionPhase =
  | "app-enter"
  | "role-select"
  | "workshop-step"
  | "async-complete";

const MOTION_SELECTOR = '[data-workflow-motion="item"], [data-workflow-motion="accent"]';
const PHASE_ATTRIBUTE = "data-workflow-phase";
const EASE_OUT_CUBIC = "cubic-bezier(0.22, 1, 0.36, 1)";

function getTargets(root: HTMLElement) {
  const targets = Array.from(root.querySelectorAll<HTMLElement>(MOTION_SELECTOR));
  return targets.length > 0 ? targets : [root];
}

function clearTargetStyles(targets: HTMLElement[]) {
  for (const el of targets) {
    el.style.removeProperty("opacity");
    el.style.removeProperty("transform");
  }
}

export function useWorkflowMotion(
  scope: RefObject<HTMLElement | null>,
  phase: WorkflowMotionPhase,
  deps: DependencyList = [],
  enabled = true,
): void {
  useEffect(() => {
    const root = scope.current;
    if (!root || !enabled) return;
    root.setAttribute(PHASE_ATTRIBUTE, phase);

    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const running: Animation[] = [];

    const cancelAll = () => {
      while (running.length > 0) {
        running.pop()?.cancel();
      }
      clearTargetStyles(getTargets(root));
    };

    const run = () => {
      cancelAll();
      if (media?.matches) {
        return;
      }

      const targets = getTargets(root);
      const accentTargets = targets.filter((item) => item.dataset.workflowMotion === "accent");
      const itemTargets = targets.filter((item) => item.dataset.workflowMotion !== "accent");
      const activeItems = itemTargets.length ? itemTargets : targets;

      const distance = phase === "app-enter" ? 10 : phase === "role-select" ? 8 : 12;
      const duration = phase === "async-complete" ? 260 : 220;
      const staggerMs = phase === "role-select" ? 30 : 40;

      activeItems.forEach((el, index) => {
        if (typeof el.animate !== "function") return;
        running.push(
          el.animate(
            [
              { opacity: 0.78, transform: `translateY(${distance}px)` },
              { opacity: 1, transform: "translateY(0)" },
            ],
            {
              duration,
              delay: Math.min(index * staggerMs, 180),
              easing: EASE_OUT_CUBIC,
              fill: "backwards",
            },
          ),
        );
      });

      for (const el of accentTargets) {
        if (typeof el.animate !== "function") continue;
        running.push(
          el.animate(
            [
              { opacity: 0.72, transform: "scale(0.985)" },
              { opacity: 1, transform: "scale(1)" },
            ],
            {
              duration: duration + 40,
              easing: EASE_OUT_CUBIC,
              fill: "backwards",
            },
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
  }, [scope, phase, enabled, ...deps]);
}
