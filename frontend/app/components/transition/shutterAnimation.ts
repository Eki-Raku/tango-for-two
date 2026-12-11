import { cardTilt } from "~/components/navigation/sceneTable";

export type ShutterParts = {
  rig: HTMLElement;
  leafA: HTMLElement;
  leafB: HTMLElement;
  card: HTMLElement;
};

type ShutterOptions = { signal?: AbortSignal; reducedMotion?: boolean; alreadyClosed?: boolean };

/** 保持终点状态的动画参数。 */
function hold(duration: number, easing: string): KeyframeAnimationOptions {
  return { duration, easing, fill: "forwards" };
}

const CLOSE_EASE = "cubic-bezier(.55,0,1,.9)";
const OPEN_EASE = "cubic-bezier(.2,.7,.3,1)";
const CLOSE_MS = 280;
const OPEN_MS = 320;
const MIN_CLOSED_MS = 400;

/**
 * 遮罩转场三拍（指南 G-M1）：
 * 1. 两片遮罩沿长边方向拍合（280ms），合上的瞬间调用 onClosed 换页，并沿接缝法向震 5px；
 * 2. 合罩至少保持 400ms，与首屏读取并行；历史导航补上省去的合页时间，完整动作至少 1 秒；
 * 3. 遮罩张开（320ms），减少动态效果时只等待目标页面。
 * 遮罩只平移不旋转，旋转由外层 rig 的 CSS 角度负责（G-M2）。
 * 中断会取消本次动画与定时器；合罩前中断不会调用 onClosed。
 */
export async function runShutter(
  parts: ShutterParts, angle: number, onClosed: () => void | Promise<void>, options: ShutterOptions = {},
): Promise<void> {
  const { rig, leafA, leafB, card } = parts;
  const { signal, reducedMotion = false, alreadyClosed = false } = options;
  const pose = (scale: number) => `rotate(${cardTilt(angle)}deg) scale(${scale})`;
  const animations: Animation[] = [];
  let minimumTimer: ReturnType<typeof setTimeout> | undefined;
  const ensureActive = () => {
    if (signal?.aborted) throw new DOMException("转场已取消", "AbortError");
  };
  const cancel = () => {
    animations.forEach(animation => animation.cancel());
  };
  const waitFor = async (promise: Promise<unknown>) => {
    ensureActive();
    let abort: (() => void) | undefined;
    try {
      await Promise.race([promise, new Promise<never>((_, reject) => {
        abort = () => reject(new DOMException("转场已取消", "AbortError"));
        signal?.addEventListener("abort", abort, { once: true });
      })]);
      ensureActive();
    } finally {
      if (abort) signal?.removeEventListener("abort", abort);
    }
  };
  const play = (element: HTMLElement, frames: Keyframe[], config: KeyframeAnimationOptions) => {
    ensureActive();
    const animation = element.animate(frames, config);
    animations.push(animation);
    return waitFor(animation.finished);
  };
  signal?.addEventListener("abort", cancel, { once: true });

  try {
    ensureActive();
    if (reducedMotion) { await waitFor(Promise.resolve(onClosed())); return; }
    // 遮罩架为防旋转露角而放大，运动距离只取视口在接缝法向上的投影。
    // 否则横向/纵向会有不同长度的屏外空行程，可见动作远短于声明时长。
    const viewport = rig.ownerDocument.documentElement;
    const radians = angle * Math.PI / 180;
    const travel = (Math.abs(Math.sin(radians)) * viewport.clientWidth
      + Math.abs(Math.cos(radians)) * viewport.clientHeight) / 2 + rig.clientHeight * .005 + 1;
    const shutA: Keyframe[] = [{ transform: `translateY(${-travel}px)` }, { transform: "translateY(0)" }];
    const shutB: Keyframe[] = [{ transform: `translateY(${travel}px)` }, { transform: "translateY(0)" }];
    await Promise.all([
      play(leafA, alreadyClosed ? [shutA[1], shutA[1]] : shutA, hold(alreadyClosed ? 0 : CLOSE_MS, CLOSE_EASE)),
      play(leafB, alreadyClosed ? [shutB[1], shutB[1]] : shutB, hold(alreadyClosed ? 0 : CLOSE_MS, CLOSE_EASE)),
    ]);
    ensureActive();
    const ready = waitFor(Promise.resolve(onClosed()));
    const minimumHold = new Promise<void>(resolve => {
      minimumTimer = setTimeout(resolve, MIN_CLOSED_MS + (alreadyClosed ? CLOSE_MS : 0));
    });
    // 立即观察导航失败；稍后仍由 await ready 将失败交给调用方。
    void ready.catch(() => undefined);
    if (!alreadyClosed) void play(rig,
      [{ transform: "translateY(0)" }, { transform: "translateY(5px)" }, { transform: "translateY(0)" }],
      { duration: 140, easing: "ease-out" },
    ).catch(() => undefined);
    void play(card,
      [{ opacity: 0, transform: pose(1) }, { opacity: 1, transform: pose(1) }],
      hold(140, "ease-out"),
    ).catch(() => undefined);
    await waitFor(Promise.all([ready, minimumHold]));
    // 卡片淡出与开罩同时开始，不增加导航等待。
    void play(card, [{ opacity: 0 }], hold(100, "ease-out")).catch(() => undefined);
    await Promise.all([
      play(leafA, [...shutA].reverse(), hold(OPEN_MS, OPEN_EASE)),
      play(leafB, [...shutB].reverse(), hold(OPEN_MS, OPEN_EASE)),
    ]);
  } catch (error) {
    if (!signal?.aborted) throw error;
  } finally {
    clearTimeout(minimumTimer);
    signal?.removeEventListener("abort", cancel);
    cancel();
  }
}
