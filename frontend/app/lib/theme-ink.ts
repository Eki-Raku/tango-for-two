import { createEdgeNoise } from "./ink-geometry";

/**
 * 主题滴墨晕染：新主题从最近一次点击处像一滴墨落下，带不规则墨边向外洇开直至铺满整页。
 * 基于 View Transitions：旧画面静止，新画面用逐帧生成的 polygon clip-path 揭开。
 * 不支持 View Transitions、偏好减少动态效果或明暗未实际变化时直接切换。
 */

type InkViewTransition = {
  ready: Promise<void>;
  finished: Promise<void>;
  skipTransition?: () => void;
};
type InkDocument = Document & { startViewTransition?: (update: () => void) => InkViewTransition };

const POINTER_FRESH_MS = 1200;
const DURATION_MS = 520;
const POINTS = 72;
const FRAMES = 18;

let lastPointer: { x: number; y: number; at: number } | null = null;
let activeTransition: InkViewTransition | null = null;
let transitionGeneration = 0;

if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", event => {
    lastPointer = { x: event.clientX, y: event.clientY, at: performance.now() };
  }, { capture: true, passive: true });
}

/** 点击优先；键盘操作取当前焦点中心；都没有时从视口中心落墨。 */
function inkOrigin() {
  if (lastPointer && performance.now() - lastPointer.at < POINTER_FRESH_MS) return lastPointer;
  const focused = document.activeElement;
  if (typeof HTMLElement !== "undefined" && focused instanceof HTMLElement && focused !== document.body) {
    const box = focused.getBoundingClientRect();
    if (box.width || box.height) return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  }
  return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
}

function buildInkKeyframes(x: number, y: number) {
  const width = window.innerWidth, height = window.innerHeight;
  const cover = Math.hypot(Math.max(x, width - x), Math.max(y, height - y));
  const noise = createEdgeNoise();
  const frames: Keyframe[] = [];
  for (let frame = 0; frame <= FRAMES; frame += 1) {
    const t = frame / FRAMES;
    // 先缓后急再缓：墨滴触纸瞬间较慢，随后沿纤维迅速洇开，最后铺满。
    const spread = t < 0.12 ? (t / 0.12) ** 2 * 0.04 : 0.04 + 0.96 * (1 - (1 - (t - 0.12) / 0.88) ** 3);
    const radius = Math.max(2, cover * 1.3 * spread);
    // 边缘起伏在洇开中段最明显，铺满前收平，保证最终完全覆盖。
    const roughness = 0.34 * Math.sin(Math.min(1, t * 1.15) * Math.PI) ** 0.8 * (1 - t) ** 0.35;
    const points: string[] = [];
    for (let index = 0; index < POINTS; index += 1) {
      const angle = (index / POINTS) * Math.PI * 2;
      const r = radius * (1 + roughness * noise(angle, t));
      points.push(`${(x + Math.cos(angle) * r).toFixed(1)}px ${(y + Math.sin(angle) * r).toFixed(1)}px`);
    }
    frames.push({ clipPath: `polygon(${points.join(",")})`, offset: t });
  }
  return frames;
}

/** 在滴墨转场中执行主题切换；changes=false 或 animate=false 时不播放动画。 */
export function withThemeInk(
  apply: () => void,
  changes: boolean,
  options: { animate?: boolean } = {},
) {
  const doc = document as InkDocument;
  const root = document.documentElement;
  const reducedMedia = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const reduced = reducedMedia?.matches === true;
  const animate = options.animate !== false;
  transitionGeneration += 1;
  const gen = transitionGeneration;
  if (activeTransition) {
    try { activeTransition.skipTransition?.(); } catch { /* Ignore skipped transition state. */ }
    activeTransition = null;
  }
  if (!animate || !changes || reduced || typeof doc.startViewTransition !== "function") {
    delete root.dataset.themeInk;
    apply();
    return;
  }
  const { x, y } = inkOrigin();
  root.dataset.themeInk = "running";
  let transition: InkViewTransition;
  try {
    transition = doc.startViewTransition.call(doc, () => {
      if (gen !== transitionGeneration) return;
      apply();
    });
    activeTransition = transition;
  } catch {
    delete root.dataset.themeInk;
    activeTransition = null;
    apply();
    return;
  }
  const onReducedMotionChange = (event: MediaQueryListEvent) => {
    if (!event.matches) return;
    if (gen === transitionGeneration) delete root.dataset.themeInk;
    if (activeTransition === transition) activeTransition = null;
    try { transition.skipTransition?.(); } catch { /* Ignore skipped transition state. */ }
  };
  reducedMedia?.addEventListener?.("change", onReducedMotionChange);
  transition.ready.then(() => {
    if (gen !== transitionGeneration || reducedMedia?.matches) return;
    root.animate(buildInkKeyframes(x, y), {
      duration: DURATION_MS, easing: "linear", pseudoElement: "::view-transition-new(root)",
    });
  }).catch(() => undefined);
  transition.finished.catch(() => undefined).finally(() => {
    reducedMedia?.removeEventListener?.("change", onReducedMotionChange);
    if (gen === transitionGeneration) {
      delete root.dataset.themeInk;
      if (activeTransition === transition) activeTransition = null;
    }
  });
}
