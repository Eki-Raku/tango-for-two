import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { computeCassetteTickPercent } from "./cassetteMeterScale";

type CassetteDeckMeterProps = {
  ratioValue: number;
  ratioLabel: string;
  unattributedNote?: string | null;
};

const RESTING_X = 0.28;
const RESTING_Y = 0.30;
const MAX_SCRUB_DEG = 58;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** 橡胶阻尼软限幅：拉动越接近行程极限阻力越大，绝不硬撞死墙。 */
function rubberBandScrub(rawDeg: number): number {
  return MAX_SCRUB_DEG * Math.tanh(rawDeg / MAX_SCRUB_DEG);
}

type SpringState = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  tx: number;
  ty: number;
  presence: number;
  vPresence: number;
  tPresence: number;
  scrub: number;
  vScrub: number;
  tScrub: number;
  dragging: boolean;
  hovering: boolean;
  lastPointerX: number;
  lastPointerT: number;
  pointerVelX: number;
};

/**
 * 酒红探戈 · Red Seal v2.0 模拟磁带卡座仪表窗：
 * - 外壳采用明/暗双版手绘硬卡纸肌理 + 纯矢量墨金边框圆钉 + 赛璐璐六齿双卷轴；
 * - 观察窗采用双平面光学厚亚克力建模（主天光斜反射带 + 反向内折射色散层 + 顶部倒角菲涅尔掠光）；
 * - 交互全链路基于 60fps 阻尼弹簧物理引擎直写 CSS 变量（零 React 逐帧重渲染，静止自动休眠）：
 *   入场/移动平滑阻尼跟随、拖动带磁带张力橡胶软限幅、松手触发欠阻尼弹性回弹，离场缓慢回归 135° 静置光角。
 */
export function CassetteDeckMeter({ ratioValue, ratioLabel, unattributedNote }: CassetteDeckMeterProps) {
  const windowRef = useRef<HTMLDivElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const dragOriginXRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number>(0);

  const [dragging, setDragging] = useState(false);
  const [hovering, setHovering] = useState(false);

  const displayPercent = computeCassetteTickPercent(ratioValue);
  const supplyScale = 1 - (displayPercent / 100) * 0.14;
  const takeupScale = 0.86 + (displayPercent / 100) * 0.14;
  const baseRotation = Math.round(displayPercent * 2.4);
  const baseRotationRef = useRef(baseRotation);
  baseRotationRef.current = baseRotation;

  const springRef = useRef<SpringState>({
    x: RESTING_X,
    y: RESTING_Y,
    vx: 0,
    vy: 0,
    tx: RESTING_X,
    ty: RESTING_Y,
    presence: 0,
    vPresence: 0,
    tPresence: 0,
    scrub: 0,
    vScrub: 0,
    tScrub: 0,
    dragging: false,
    hovering: false,
    lastPointerX: 0,
    lastPointerT: 0,
    pointerVelX: 0,
  });

  const applyDomOptics = useCallback((s: SpringState) => {
    const el = windowRef.current;
    if (!el) return;
    const shiftX = s.x - 0.5;
    const shiftY = s.y - 0.5;
    // 主反光带随视角与微幅拖动惯性轻柔滑动，并产生自然倾角偏移
    const sheenTx = shiftX * 26 + s.scrub * 0.08;
    const sheenTy = shiftY * 10;
    const sheenRot = shiftX * 4.2 + shiftY * 2.1;
    // 反向内部折射层（-0.44x 视差），制造 3mm 厚亚克力前后双折射体量
    const refractTx = -shiftX * 13 - s.scrub * 0.04;
    const refractTy = -shiftY * 6;
    // 顶部倒角菲涅尔掠光位置与边缘亮部权重
    const glintPos = 14 + s.x * 72;
    const sheenAlpha = 0.44 + s.presence * 0.44;
    const refractAlpha = 0.30 + s.presence * 0.46;
    const glintAlpha = 0.26 + s.presence * 0.56;
    // 双卷盘随磁带张力与轻微相位差旋转，进度条微幅弹性形变
    const leftDeg = baseRotationRef.current + s.scrub;
    const rightDeg = baseRotationRef.current * 1.18 + s.scrub * 1.14;
    const tapeNudge = Math.max(-2.6, Math.min(2.6, s.scrub * 0.042));

    el.style.setProperty("--sheen-tx", `${sheenTx.toFixed(2)}%`);
    el.style.setProperty("--sheen-ty", `${sheenTy.toFixed(2)}%`);
    el.style.setProperty("--sheen-rot", `${sheenRot.toFixed(2)}deg`);
    el.style.setProperty("--sheen-alpha", sheenAlpha.toFixed(3));
    el.style.setProperty("--refract-tx", `${refractTx.toFixed(2)}%`);
    el.style.setProperty("--refract-ty", `${refractTy.toFixed(2)}%`);
    el.style.setProperty("--refract-alpha", refractAlpha.toFixed(3));
    el.style.setProperty("--glint-pos", `${glintPos.toFixed(2)}%`);
    el.style.setProperty("--glint-alpha", glintAlpha.toFixed(3));
    el.style.setProperty("--reel-left-deg", `${leftDeg.toFixed(2)}deg`);
    el.style.setProperty("--reel-right-deg", `${rightDeg.toFixed(2)}deg`);
    el.style.setProperty("--tape-nudge", `${tapeNudge.toFixed(2)}px`);
  }, []);

  const stepPhysics = useCallback((now: number) => {
    const s = springRef.current;
    const rawDt = lastFrameRef.current ? (now - lastFrameRef.current) / 1000 : 1 / 60;
    lastFrameRef.current = now;
    // 防止切后台回切时 dt 过大导致弹簧发散
    const dt = Math.min(0.032, Math.max(0.004, rawDt));

    // 1. 光学视角平滑阻尼弹簧（悬停轻盈跟手，离场优雅滑回静置角）
    const kOpt = s.hovering || s.dragging ? 125 : 68;
    const cOpt = s.hovering || s.dragging ? 20.5 : 15.2;
    s.vx += ((s.tx - s.x) * kOpt - s.vx * cOpt) * dt;
    s.vy += ((s.ty - s.y) * kOpt - s.vy * cOpt) * dt;
    s.x += s.vx * dt;
    s.y += s.vy * dt;

    // 2. 反光可见度平滑过渡弹簧（入场/离场零突兀跳变）
    const kPres = 82;
    const cPres = 16.8;
    s.vPresence += ((s.tPresence - s.presence) * kPres - s.vPresence * cPres) * dt;
    s.presence = Math.max(0, Math.min(1.15, s.presence + s.vPresence * dt));

    // 3. 磁带卷盘张力弹簧：拖动时高刚度跟手，松手时欠阻尼弹性回弹（真实磁带张力回弹感！）
    const kScrub = s.dragging ? 270 : 185;
    const cScrub = s.dragging ? 29.0 : 12.8;
    s.vScrub += ((s.tScrub - s.scrub) * kScrub - s.vScrub * cScrub) * dt;
    s.scrub += s.vScrub * dt;

    applyDomOptics(s);

    const settled = !s.dragging
      && Math.abs(s.tx - s.x) < 0.0008 && Math.abs(s.vx) < 0.002
      && Math.abs(s.ty - s.y) < 0.0008 && Math.abs(s.vy) < 0.002
      && Math.abs(s.tPresence - s.presence) < 0.002 && Math.abs(s.vPresence) < 0.004
      && Math.abs(s.tScrub - s.scrub) < 0.04 && Math.abs(s.vScrub) < 0.12;

    if (settled) {
      s.x = s.tx;
      s.y = s.ty;
      s.vx = 0;
      s.vy = 0;
      s.presence = s.tPresence;
      s.vPresence = 0;
      s.scrub = s.tScrub;
      s.vScrub = 0;
      applyDomOptics(s);
      rafRef.current = null;
      lastFrameRef.current = 0;
      return;
    }

    rafRef.current = window.requestAnimationFrame(stepPhysics);
  }, [applyDomOptics]);

  const ensureLoop = useCallback(() => {
    if (prefersReducedMotion()) return;
    if (rafRef.current === null && typeof window !== "undefined") {
      lastFrameRef.current = 0;
      rafRef.current = window.requestAnimationFrame(stepPhysics);
    }
  }, [stepPhysics]);

  useEffect(() => {
    applyDomOptics(springRef.current);
  }, [baseRotation, applyDomOptics]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  const updatePointerTarget = useCallback((event: PointerEvent<HTMLDivElement>, isDrag: boolean) => {
    if (prefersReducedMotion()) return;
    const el = windowRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const nx = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const ny = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
    const s = springRef.current;
    const now = performance.now();
    if (s.lastPointerT > 0) {
      const dtMs = Math.max(4, now - s.lastPointerT);
      const instVel = ((event.clientX - s.lastPointerX) / dtMs) * 1000;
      s.pointerVelX = s.pointerVelX * 0.65 + instVel * 0.35;
    }
    s.lastPointerX = event.clientX;
    s.lastPointerT = now;

    s.tx = nx;
    s.ty = ny;
    s.tPresence = isDrag ? 1 : 0.78;
    if (isDrag && dragOriginXRef.current !== null) {
      s.tScrub = rubberBandScrub((event.clientX - dragOriginXRef.current) * 0.46);
    } else if (!s.dragging) {
      // 悬停轻扫时给予极克制的微动耦合（±4.5°），不喧宾夺主
      s.tScrub = (nx - RESTING_X) * 6.5;
    }
    ensureLoop();
  }, [ensureLoop]);

  const handlePointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (prefersReducedMotion()) return;
    if (event.button !== 0 && event.pointerType === "mouse") return;
    if (activePointerIdRef.current !== null) return;
    activePointerIdRef.current = event.pointerId;
    dragOriginXRef.current = event.clientX;
    const s = springRef.current;
    s.dragging = true;
    s.hovering = true;
    s.lastPointerX = event.clientX;
    s.lastPointerT = performance.now();
    s.pointerVelX = 0;
    setDragging(true);
    setHovering(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // 合成指针事件无 capture 时安全忽略
    }
    updatePointerTarget(event, true);
  }, [updatePointerTarget]);

  const handlePointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (prefersReducedMotion()) return;
    const activeId = activePointerIdRef.current;
    if (activeId !== null) {
      if (event.pointerId !== activeId) return;
      updatePointerTarget(event, true);
      return;
    }
    springRef.current.hovering = true;
    setHovering(true);
    updatePointerTarget(event, false);
  }, [updatePointerTarget]);

  const releaseDrag = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== null && event.pointerId !== activePointerIdRef.current) return;
    const wasDragging = springRef.current.dragging;
    activePointerIdRef.current = null;
    dragOriginXRef.current = null;
    const s = springRef.current;
    s.dragging = false;
    setDragging(false);
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // 安全忽略
    }
    if (wasDragging) {
      // 松手瞬间释放磁带张力：把末尾甩动速度温和注入回弹弹簧，并弹回 0°
      const throwKick = Math.max(-240, Math.min(240, s.pointerVelX * 0.14));
      s.vScrub += throwKick;
      s.tScrub = 0;
      s.tPresence = s.hovering ? 0.72 : 0;
      if (!s.hovering) {
        s.tx = RESTING_X;
        s.ty = RESTING_Y;
      }
      ensureLoop();
    }
  }, [ensureLoop]);

  const handlePointerLeave = useCallback(() => {
    const s = springRef.current;
    s.hovering = false;
    setHovering(false);
    if (activePointerIdRef.current !== null) return;
    // 指针移出：光学反光、倒角掠光与卷盘一并平滑弹簧回弹至静置态，绝不瞬间跳变
    s.tx = RESTING_X;
    s.ty = RESTING_Y;
    s.tPresence = 0;
    s.tScrub = 0;
    ensureLoop();
  }, [ensureLoop]);

  const initialStyle = {
    "--sheen-tx": "-5.72%",
    "--sheen-ty": "-2.00%",
    "--sheen-rot": "-1.34deg",
    "--sheen-alpha": "0.44",
    "--refract-tx": "2.86%",
    "--refract-ty": "1.20%",
    "--refract-alpha": "0.30",
    "--glint-pos": "34.16%",
    "--glint-alpha": "0.26",
    "--reel-left-deg": `${baseRotation}deg`,
    "--reel-right-deg": `${(baseRotation * 1.18).toFixed(1)}deg`,
    "--reel-left-scale": supplyScale.toFixed(3),
    "--reel-right-scale": takeupScale.toFixed(3),
    "--tape-nudge": "0px",
  } as CSSProperties;

  return (
    <div className="credit-account-consumption cassette-deck-shell">
      <div className="cassette-deck-chassis">
        <div className="cassette-deck-header" aria-hidden="true">
          <span className="cassette-deck-code">
            本周期已用
            <span className="cassette-deck-code-sub"> · USED QUOTA</span>
          </span>
          <span className="cassette-deck-ratio">{ratioLabel}</span>
        </div>
        <div
          ref={windowRef}
          className="cassette-acrylic-window"
          data-active={hovering ? "true" : "false"}
          data-dragging={dragging ? "true" : "false"}
          style={initialStyle}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={releaseDrag}
          onPointerCancel={releaseDrag}
          onLostPointerCapture={releaseDrag}
          onPointerLeave={handlePointerLeave}
        >
          <div className="cassette-window-cavity" aria-hidden="true">
            <span className="cassette-reel cassette-reel-left" />
            <div className="cassette-meter-bay">
              <div className="credits-meter-scale">
                <span style={{ width: `${displayPercent}%` }} />
              </div>
              <div className="cassette-meter-ruler" />
            </div>
            <span className="cassette-reel cassette-reel-right" />
          </div>
          <span className="cassette-acrylic-sheen" aria-hidden="true" />
          <span className="cassette-acrylic-bezel" aria-hidden="true" />
        </div>
      </div>
      <p className="settings-caption">
        <span>{ratioLabel === "未分配额度" ? ratioLabel : `已消费占本周期额度 ${ratioLabel}`}</span>
        {unattributedNote ? <span>{unattributedNote}</span> : null}
      </p>
    </div>
  );
}
