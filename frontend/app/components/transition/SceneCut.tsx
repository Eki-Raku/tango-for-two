import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation, useNavigate, useNavigation, useNavigationType, useResolvedPath, type LinkProps, type To, type NavigateFunction, type NavigateOptions } from "react-router";
import { findScene, pickShutterAngle, type SceneEntry } from "~/components/navigation/sceneTable";
import { SceneGlyph } from "./SceneGlyph";
import { runShutter } from "./shutterAnimation";
import { usePanelFade } from "./usePanelFade";
import { T2Toast } from "~/components/ui/t2-toast";
import { useT2Notice } from "~/hooks/useT2Notice";

export type SceneReadyState = "pending" | "ready" | "empty" | "error";
type PendingCut = {
  path: string; options?: NavigateOptions; scene: SceneEntry; angle: number; reducedMotion: boolean; alreadyClosed: boolean; local: boolean;
  originKey: string; controller: AbortController; ready: Promise<void>; release: () => void;
  started: boolean; blocked: boolean; createdAt: number;
};
type SceneCutContextValue = {
  cutTo: (path: string, options?: NavigateOptions) => void;
  reportBlocker?: (state: "blocked" | "proceeding" | "unblocked") => void;
  register?: (element: HTMLElement, state: SceneReadyState) => () => void;
  shell: boolean;
};
const SceneCutContext = createContext<SceneCutContextValue | null>(null);
const reduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/** 只报告已有首屏状态；隐藏面板和旧账号的报告不参与本次揭幕。 */
export function SceneReady({ state }: { state: SceneReadyState }) {
  const ref = useRef<HTMLSpanElement>(null);
  const register = useContext(SceneCutContext)?.register;
  useLayoutEffect(() => { if (ref.current) return register?.(ref.current, state); }, [register, state]);
  return <span ref={ref} hidden data-scene-ready={state} />;
}

export function SceneCutProvider({ children, scope = "public" }: { children: ReactNode; scope?: string }) {
  const navigate = useNavigate(), location = useLocation(), navigation = useNavigation();
  const navigationType = useNavigationType();
  const [pending, setPending] = useState<PendingCut | null>(null);
  const [blocked, setBlocked] = useState(false), [waiting, setWaiting] = useState(false);
  const [shellOrigin, setShellOrigin] = useState<string | null>(null);
  const { notice, showError, clearNotice } = useT2Notice();
  const active = useRef<PendingCut | null>(null);
  const reports = useRef(new Map<HTMLElement, { stamp: string; state: SceneReadyState }>());
  const rig = useRef<HTMLDivElement>(null), leafA = useRef<HTMLDivElement>(null), leafB = useRef<HTMLDivElement>(null), card = useRef<HTMLDivElement>(null);
  const stamp = JSON.stringify([scope, location.key]);
  const live = useRef({ location, navigate, stamp }); live.current = { location, navigate, stamp };
  const register = useCallback((element: HTMLElement, state: SceneReadyState) => {
    const record = { stamp, state }; reports.current.set(element, record);
    return () => { if (reports.current.get(element) === record) reports.current.delete(element); };
  }, [stamp]);
  const start = useCallback((path: string, alreadyClosed = false, originKey = live.current.location.key, options?: NavigateOptions) => {
    const current = live.current.location;
    active.current?.controller.abort();
    active.current = null;
    setShellOrigin(null); setBlocked(false); setWaiting(false);
    if (!alreadyClosed && current.pathname + current.search + current.hash === path) { setPending(null); if (options) void live.current.navigate(path, options); return; }
    const scene = findScene(path);
    if (!scene) { setPending(null); if (!alreadyClosed) void live.current.navigate(path, options); return; }
    let release = () => {};
    const ready = new Promise<void>(resolve => { release = resolve; });
    const controller = new AbortController();
    controller.signal.addEventListener("abort", release, { once: true });
    const cut: PendingCut = { path, options, scene, angle: pickShutterAngle(scene), originKey, controller, ready, release,
      reducedMotion: reduced() || (!alreadyClosed && current.pathname !== "/" && scene === findScene(current.pathname)),
      local: !alreadyClosed && current.pathname !== "/" && scene === findScene(current.pathname),
      alreadyClosed, started: alreadyClosed, blocked: false, createdAt: performance.now() };
    active.current = cut; clearNotice(); setBlocked(false); setWaiting(false); setPending(cut);
  }, [clearNotice]);
  const cutTo = useCallback((path: string, options?: NavigateOptions) => start(path, false, undefined, options), [start]);
  const reportBlocker = useCallback((state: "blocked" | "proceeding" | "unblocked") => {
    const cut = active.current;
    if (!cut?.started || cut.controller.signal.aborted) return;
    if (state === "blocked") { cut.blocked = true; setBlocked(true); setShellOrigin(null); }
    else if (state === "proceeding") { cut.blocked = false; cut.createdAt = performance.now(); setBlocked(false); }
    else if (cut.blocked) {
      cut.controller.abort(); active.current = null; setPending(null); setBlocked(false); setShellOrigin(null);
    }
  }, []);

  // 历史导航已提交时不伪造退出，也不再次写入历史。
  const previousLocation = useRef(location);
  useLayoutEffect(() => {
    const previous = previousLocation.current; previousLocation.current = location;
    if (shellOrigin === location.pathname + location.search + location.hash) setShellOrigin(null);
    if (previous.key !== location.key) {
      const path = location.pathname + location.search + location.hash;
      const interrupted = navigationType === "POP" && active.current && active.current.path !== path;
      if ((!active.current || interrupted) && findScene(previous.pathname) !== findScene(location.pathname)) {
        start(path, true, previous.key);
      } else if (interrupted) {
        active.current?.controller.abort(); active.current = null; setPending(null); setShellOrigin(null);
      }
    }
  }, [location, start, shellOrigin, navigationType]);
  useEffect(() => {
    if (navigation.location && !active.current && findScene(navigation.location.pathname) !== findScene(live.current.location.pathname)) {
      start(navigation.location.pathname + navigation.location.search + navigation.location.hash, true);
    }
  }, [navigation.location, start]);

  useEffect(() => {
    if (!pending) return;
    const { controller } = pending;
    let frame = 0, committedFrames = 0, observedStamp = "";
    const check = () => {
      if (controller.signal.aborted) return;
      if (!pending.blocked && pending.started) {
        const currentLocation = live.current.location;
        const committed = currentLocation.pathname + currentLocation.search + currentLocation.hash === pending.path && currentLocation.key !== pending.originKey;
        if (observedStamp !== live.current.stamp) { observedStamp = live.current.stamp; committedFrames = 0; }
        if (committed) committedFrames++;
        const elapsed = performance.now() - pending.createdAt;
        if (elapsed > 800) setWaiting(true);
        const current = [...reports.current].filter(([element, record]) => record.stamp === live.current.stamp
          && element.isConnected && !element.parentElement?.closest('[hidden], [aria-hidden="true"]'));
        if (elapsed >= 1500 || committedFrames >= 2 && current.every(([, record]) => record.state !== "pending")) {
          if (!committed) setShellOrigin(pending.path);
          pending.release(); return;
        }
      }
      frame = requestAnimationFrame(check);
    };
    frame = requestAnimationFrame(check);
    const fail = () => {
      if (active.current !== pending || controller.signal.aborted) return;
      showError("未能打开" + pending.scene.title + "，请重试。"); setShellOrigin(null); controller.abort();
    };
    const navigateAndWait = () => {
      if (!controller.signal.aborted && !pending.alreadyClosed) {
        pending.started = true;
        try { void Promise.resolve(live.current.navigate(pending.path, pending.options)).catch(fail); } catch { fail(); }
      }
      return pending.ready;
    };
    const finish = () => {
      if (active.current !== pending) return;
      controller.abort(); active.current = null; setPending(null); setBlocked(false); setWaiting(false);
    };
    if (rig.current && leafA.current && leafB.current && card.current) {
      void runShutter({ rig: rig.current, leafA: leafA.current, leafB: leafB.current, card: card.current }, pending.angle,
        navigateAndWait, { signal: controller.signal, reducedMotion: pending.reducedMotion, alreadyClosed: pending.alreadyClosed })
        .catch(fail).finally(finish);
    }
    return () => { cancelAnimationFrame(frame); controller.abort(); };
  }, [pending, showError]);

  const shell = Boolean(shellOrigin && shellOrigin !== location.pathname + location.search + location.hash);
  const value = useMemo(() => ({ cutTo, reportBlocker, register, shell }), [cutTo, reportBlocker, register, shell]);
  return <SceneCutContext.Provider value={value}>
    {children}
    {typeof document !== "undefined" && createPortal(<div className="t2-shutter" hidden={!pending || blocked || pending.local}
      role="status" aria-label={pending?.scene.title} data-waiting={waiting || undefined}
      data-motion={pending?.reducedMotion ? "reduced" : "full"}
      style={{ "--shutter-angle": (pending?.angle ?? 0) + "deg" } as React.CSSProperties}>
      <div ref={rig} className="t2-shutter-rig" aria-hidden="true">
        <div ref={leafA} className="t2-shutter-leaf" data-leaf="a" />
        <div ref={leafB} className="t2-shutter-leaf" data-leaf="b" />
      </div>
      <div ref={card} className="t2-shutter-card" aria-hidden="true">
        {pending && <SceneGlyph name={pending.scene.glyph} className="t2-shutter-glyph" />}
        <span className="t2-shutter-title">{pending?.scene.title}</span>
      </div>
    </div>, document.body)}
    <T2Toast message={notice.message} tone={notice.tone} onDismiss={clearNotice} />
  </SceneCutContext.Provider>;
}

/** 路由代码仍在下载时遮住旧 Outlet，保留外层导航。 */
export function SceneContent({ children }: { children: ReactNode }) {
  const context = useContext(SceneCutContext);
  const location = useLocation();
  const body = useRef<HTMLDivElement>(null);
  usePanelFade(body, location.pathname, ["/memory", "/diary"].includes(location.pathname) ? ".memory-diary-content" : undefined);
  return <div className="scene-content">
    <div ref={body} className="scene-content-body" style={context?.shell ? { visibility: "hidden" } : undefined}>{children}</div>
    {context?.shell && <div className="scene-route-shell" role="status" aria-label="加载页面"><i /><i /><i /></div>}
  </div>;
}
export function useSceneCutBlocker(state: "blocked" | "proceeding" | "unblocked") {
  const report = useContext(SceneCutContext)?.reportBlocker;
  useLayoutEffect(() => { report?.(state); }, [report, state]);
}
export function useSceneCut(): SceneCutContextValue {
  const context = useContext(SceneCutContext), navigate = useNavigate();
  return useMemo(() => context ?? { cutTo: (path: string) => { void navigate(path); }, shell: false }, [context, navigate]);
}

/** 程序导航保留 replace/state 与数字历史跳转；跨域导航合罩后才提交。 */
export function useSceneNavigate(): NavigateFunction {
  const context = useContext(SceneCutContext), navigate = useNavigate();
  const cutTo = context?.cutTo;
  return useCallback(((to: To | number, options?: NavigateOptions) => {
    if (typeof to === "string" && to.startsWith("/") && findScene(to) && cutTo) return cutTo(to, options);
    if (typeof to === "number") return navigate(to);
    return navigate(to, options);
  }) as NavigateFunction, [cutTo, navigate]);
}

/** 保留链接自身回调、地址、state 和修饰键语义，不从祖先拦截点击。 */
export function SceneLink({ onClick, to, ...props }: LinkProps) {
  const context = useContext(SceneCutContext);
  const resolved = useResolvedPath(to);
  return <Link {...props} to={to} onClick={event => {
    onClick?.(event);
    if (!context || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
      || props.reloadDocument || props.download || props.target && props.target !== "_self" || !findScene(resolved.pathname)) return;
    event.preventDefault();
    context.cutTo(resolved.pathname + resolved.search + resolved.hash, { state: props.state, replace: props.replace, preventScrollReset: props.preventScrollReset });
  }} />;
}
