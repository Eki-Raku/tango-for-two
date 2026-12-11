import { type DependencyList, type RefObject, useEffect } from "react";

export type SkeletonMotionVariant = "lines" | "graph" | "breathe";

const MOTION_ATTRIBUTE = "data-skeleton-motion";
const VARIANT_ATTRIBUTE = "data-skeleton-variant";

function getTargets(root: HTMLElement, motion: string) {
  return Array.from(root.querySelectorAll<HTMLElement | SVGElement>(`[${MOTION_ATTRIBUTE}="${motion}"]`));
}

function clearSkeletonMotion(root: HTMLElement) {
  const targets = Array.from(root.querySelectorAll<HTMLElement | SVGElement>(`[${MOTION_ATTRIBUTE}]`));
  for (const el of targets) {
    el.style.removeProperty("transform");
    el.style.removeProperty("opacity");
    el.style.removeProperty("backgroundPositionX");
    el.style.removeProperty("strokeDasharray");
    el.style.removeProperty("strokeDashoffset");
    el.style.removeProperty("transformOrigin");
  }
}

function animateLines(root: HTMLElement, running: Animation[]) {
  const lines = getTargets(root, "line");
  const blocks = getTargets(root, "block");

  lines.forEach((el, index) => {
    if (typeof el.animate !== "function") return;
    running.push(
      el.animate(
        [{ backgroundPositionX: "0%" }, { backgroundPositionX: "200%" }],
        {
          duration: 1200,
          delay: index * 150,
          iterations: Infinity,
          easing: "linear",
        },
      ),
    );
  });

  blocks.forEach((el, index) => {
    if (typeof el.animate !== "function") return;
    el.style.transformOrigin = "center";
    running.push(
      el.animate(
        [
          { opacity: 1, transform: "scale(1)" },
          { opacity: 0.56, transform: "scale(0.99)" },
        ],
        {
          duration: 950,
          delay: Math.abs(index - (blocks.length - 1) / 2) * 80,
          iterations: Infinity,
          direction: "alternate",
          easing: "ease-in-out",
        },
      ),
    );
  });
}

function animateBreathe(root: HTMLElement, running: Animation[]) {
  animateLines(root, running);
  const blocks = getTargets(root, "block");
  blocks.forEach((el, index) => {
    if (typeof el.animate !== "function") return;
    running.push(
      el.animate(
        [
          { opacity: 0.72, transform: "translateY(8px) scale(0.985)" },
          { opacity: 1, transform: "translateY(0) scale(1)" },
        ],
        {
          duration: 420,
          delay: index * 45,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          fill: "backwards",
        },
      ),
    );
  });
}

function animateGraph(root: HTMLElement, running: Animation[]) {
  animateLines(root, running);

  const nodes = getTargets(root, "node");
  const links = getTargets(root, "link");
  if (nodes.length === 0 && links.length === 0) return;

  nodes.forEach((el, index) => {
    if (typeof el.animate !== "function") return;
    el.style.transformOrigin = "center";
    running.push(
      el.animate(
        [
          { opacity: 0.35, transform: "scale(0.84)" },
          { opacity: 1, transform: "scale(1)" },
          { opacity: 0.74, transform: "scale(0.98)" },
        ],
        {
          duration: 1800,
          delay: index * 120,
          iterations: Infinity,
          direction: "alternate",
          easing: "ease-in-out",
        },
      ),
    );
  });

  links.forEach((el, index) => {
    el.style.strokeDasharray = "180";
    if (typeof el.animate !== "function") return;
    running.push(
      el.animate(
        [
          { strokeDashoffset: 180, opacity: 0.68 },
          { strokeDashoffset: 0, opacity: 1 },
          { strokeDashoffset: -42, opacity: 0.85 },
        ],
        {
          duration: 1950,
          delay: 150 + index * 100,
          iterations: Infinity,
          easing: "linear",
        },
      ),
    );
  });
}

export function useSkeletonMotion<TElement extends HTMLElement>(
  scope: RefObject<TElement | null>,
  variant: SkeletonMotionVariant,
  deps: DependencyList = [],
): void {
  useEffect(() => {
    const root = scope.current;
    if (!root) return;

    root.setAttribute(VARIANT_ATTRIBUTE, variant);
    root.classList.add("t2-skeleton-motion-enabled");

    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const running: Animation[] = [];

    const cancelAll = () => {
      while (running.length > 0) {
        running.pop()?.cancel();
      }
      clearSkeletonMotion(root);
    };

    const run = () => {
      cancelAll();
      if (media?.matches) {
        return;
      }
      if (variant === "graph") {
        animateGraph(root, running);
        return;
      }
      if (variant === "breathe") {
        animateBreathe(root, running);
        return;
      }
      animateLines(root, running);
    };

    run();
    const onMotionChange = () => run();
    media?.addEventListener?.("change", onMotionChange);

    return () => {
      media?.removeEventListener?.("change", onMotionChange);
      cancelAll();
      root.classList.remove("t2-skeleton-motion-enabled");
      root.removeAttribute(VARIANT_ATTRIBUTE);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, variant, ...deps]);
}
