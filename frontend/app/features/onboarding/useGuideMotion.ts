import { useLayoutEffect, useRef, type RefObject } from "react";

export type GuidePosition = { x: number; y: number; w: number; h: number; vx: number; vy: number; vw: number; vh: number };
type Box = Pick<GuidePosition, "x" | "y" | "w" | "h">;
type Props = {
  layer: RefObject<HTMLDivElement | null>; tip: RefObject<HTMLDivElement | null>;
  hole: RefObject<SVGRectElement | null>; outline: RefObject<SVGRectElement | null>;
  position: GuidePosition | null; element?: HTMLElement; host: HTMLElement | null;
};

const easeInOutCubic = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

const easeOutBack = (t: number, overshoot = 1.2) => {
  const k = t - 1;
  return 1 + (overshoot + 1) * k * k * k + overshoot * k * k;
};

const setSvgRect = (node: SVGRectElement, box: Box, padding = 0) => {
  node.setAttribute("x", String(box.x - padding));
  node.setAttribute("y", String(box.y - padding));
  node.setAttribute("width", String(Math.max(0, box.w + padding * 2)));
  node.setAttribute("height", String(Math.max(0, box.h + padding * 2)));
};

// SVG geometry stays outside layout; scrolling updates the destination without replaying entry.
export function useGuideMotion({ layer, tip, hole, outline, position, element, host }: Props) {
  const destination = useRef(position);
  const drawn = useRef<Box | null>(null);
  const introduced = useRef(false);
  const paint = useRef<(() => void) | null>(null);
  const paintedElement = useRef<HTMLElement | undefined>(undefined);

  useLayoutEffect(() => {
    destination.current = position;
    if (paintedElement.current === element) paint.current?.();
  }, [position, element]);

  useLayoutEffect(() => {
    const aperture = hole.current;
    const edge = outline.current;
    const card = tip.current;
    if (!element || !aperture || !edge || !card || !destination.current) {
      drawn.current = null;
      return;
    }

    const p = destination.current;
    const first = !introduced.current;
    introduced.current = true;
    const start: Box = drawn.current || (first
      ? { x: p.vx, y: p.vy, w: p.vw, h: p.vh }
      : { x: p.x - 12, y: p.y - 12, w: p.w + 24, h: p.h + 24 });

    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let rafId = 0;
    let progress = 1;
    let padding = 0;
    const animations: Animation[] = [];

    const draw = () => {
      const end = destination.current;
      if (!end) return;
      const box = {
        x: start.x + (end.x - start.x) * progress,
        y: start.y + (end.y - start.y) * progress,
        w: start.w + (end.w - start.w) * progress,
        h: start.h + (end.h - start.h) * progress,
      };
      setSvgRect(aperture, box);
      setSvgRect(edge, box, padding);
      drawn.current = box;
    };

    const settleStatic = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      while (animations.length > 0) animations.pop()?.cancel();
      progress = 1;
      padding = 0;
      card.style.opacity = "1";
      card.style.transform = "";
      edge.style.opacity = "1";
      draw();
    };

    paint.current = draw;
    paintedElement.current = element;

    const startMotion = () => {
      if (media?.matches) {
        settleStatic();
        return;
      }

      progress = 0;
      padding = 4;
      draw();

      const moveDuration = first ? 460 : 300;
      const settleDuration = 220;
      const startedAt = performance.now();

      if (typeof edge.animate === "function") {
        animations.push(
          edge.animate(
            [{ opacity: 0 }, { opacity: 1 }],
            { duration: 180, delay: Math.max(0, moveDuration - 120), easing: "ease-out", fill: "backwards" },
          ),
        );
      }
      if (typeof card.animate === "function") {
        animations.push(
          card.animate(
            [
              { opacity: 0, transform: "translateY(6px)" },
              { opacity: 1, transform: "translateY(0)" },
            ],
            {
              duration: 180,
              delay: Math.max(0, moveDuration - 60),
              easing: "cubic-bezier(0.22, 1, 0.36, 1)",
              fill: "backwards",
            },
          ),
        );
      }

      const tick = (now: number) => {
        const elapsed = now - startedAt;
        const moveRatio = Math.min(1, elapsed / moveDuration);
        progress = easeInOutCubic(moveRatio);
        if (elapsed >= moveDuration) {
          const settleRatio = Math.min(1, (elapsed - moveDuration) / settleDuration);
          padding = 4 * (1 - easeOutBack(settleRatio));
        } else {
          padding = 4;
        }
        draw();
        if (elapsed < moveDuration + settleDuration) {
          rafId = requestAnimationFrame(tick);
        } else {
          rafId = 0;
          progress = 1;
          padding = 0;
          draw();
        }
      };

      rafId = requestAnimationFrame(tick);
    };

    startMotion();
    const onMotionChange = () => {
      if (media?.matches) settleStatic();
    };
    media?.addEventListener?.("change", onMotionChange);

    return () => {
      media?.removeEventListener?.("change", onMotionChange);
      paint.current = null;
      const last = drawn.current;
      if (rafId) cancelAnimationFrame(rafId);
      while (animations.length > 0) animations.pop()?.cancel();
      drawn.current = last;
    };
  }, [element, host, layer, hole, outline, tip]);
}
