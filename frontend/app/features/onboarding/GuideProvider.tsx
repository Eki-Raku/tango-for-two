import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { useAppConfig } from "~/hooks/useAppConfig";
import { createAccountSessionKey, selectCurrentAuthSessionId } from "~/lib/account-scope";
import { selectAuthUser, useAuthStore } from "~/stores";
import { guideApi, guideRouteFor, type GuideState, type GuideStep } from "./guide-api";
import { GuideSpotlight } from "./GuideSpotlight";
import { useAccess } from "~/features/access/AccessProvider";

type Patch = { step?: GuideStep; paused?: boolean; status?: "dismissed" | "completed" };
type GuideContextValue = {
  state: GuideState | null; error: boolean; running: boolean; step: GuideStep;
  openGuide(): void; replay(): void; retry(): void;
  saved(step: "name" | "avatar" | "timezone"): void;
  workshopStage(stage: number): void; roleCreated(): void;
};
const GuideContext = createContext<GuideContextValue | null>(null);
export const useGuide = () => useContext(GuideContext);

export function GuideProvider({ children }: { children: ReactNode }) {
  const { backendPath } = useAppConfig();
  const user = useAuthStore(selectAuthUser);
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const key = createAccountSessionKey({ backendPath, accountId: user?.user_id, sessionId });
  const access = useAccess();
  if (!["settings.guide.view", "profile.view", "profile.manage", "roles.view", "roles.manage", "workshop.view", "workshop.generate", "chat.view"].every(access.can)) return <>{children}</>;
  return <ScopedGuideProvider key={key} backendPath={backendPath} sessionId={sessionId}>{children}</ScopedGuideProvider>;
}

function ScopedGuideProvider({ children, backendPath, sessionId }: { children: ReactNode; backendPath: string; sessionId: string }) {
  const config = useAppConfig();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [state, setState] = useState<GuideState | null>(null);
  const [step, setStep] = useState<GuideStep>("name");
  const [part, setPart] = useState(0);
  const [running, setRunning] = useState(false);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState(false);
  const [readKey, setReadKey] = useState(0);
  const replaying = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const pending = useRef<Patch | null>(null);
  const sending = useRef(false);
  const started = useRef(false);
  const stateRef = useRef(state);
  stateRef.current = state;
  const progress = useRef({ step, running });
  progress.current = { step, running };
  useEffect(() => { setMuted(false); }, [pathname]);

  useEffect(() => {
    if (!config.remoteReady || !sessionId) return;
    const lifetime = new AbortController();
    controller.current = lifetime;
    guideApi.read(backendPath, { expectedSessionId: sessionId, signal: lifetime.signal }).then(result => {
      if (lifetime.signal.aborted) return;
      setState(result);
      if (result.status !== "active") {
        pending.current = null;
        if (!replaying.current) setRunning(false);
      }
      setError(Boolean(pending.current));
      if (!started.current && result.version === 2 && result.status === "active" && !result.paused) {
        started.current = true;
        setStep(result.step); setRunning(true);
        navigate(guideRouteFor(result.step));
      }
    }).catch(() => { if (!lifetime.signal.aborted) setError(true); });
    return () => lifetime.abort();
  }, [backendPath, sessionId, config.remoteReady, readKey, navigate]);

  // 只串行保存最新进度；失败留给显式重试，业务操作不受引导存储影响。
  const flush = useCallback(async () => {
    const signal = controller.current?.signal;
    if (sending.current || !signal || signal.aborted) return;
    sending.current = true;
    try {
      while (pending.current && !signal.aborted) {
        const patch = pending.current;
        const result = await guideApi.update(patch, backendPath, { expectedSessionId: sessionId, signal });
        if (signal.aborted) return;
        setState(result); setError(false);
        if (result.status !== "active" && !replaying.current) setRunning(false);
        if (pending.current === patch) pending.current = null;
      }
    } catch { if (!signal.aborted) setError(true); }
    finally { sending.current = false; }
  }, [backendPath, sessionId]);
  const persist = useCallback((patch: Patch) => {
    if (replaying.current || stateRef.current?.status !== "active") return;
    pending.current = { ...pending.current, ...patch };
    void flush();
  }, [flush]);
  const advance = useCallback((next: GuideStep) => {
    setStep(next); setPart(0); setMuted(false);
    persist({ step: next });
  }, [persist]);
  const saved = useCallback((completed: "name" | "avatar" | "timezone") => {
    if (!progress.current.running || progress.current.step !== completed) return;
    advance(completed === "name" ? "avatar" : completed === "avatar" ? "timezone" : "role");
  }, [advance]);
  const workshopStage = useCallback((stage: number) => {
    if (!running) return;
    if (stage === 1 && ["profile", "memories", "create"].includes(step)) {
      setStep("role"); setPart(0); setMuted(false);
    } else if (stage === 2 && ["role", "memories", "create"].includes(step)) advance("profile");
    else if (stage === 3 && (step === "role" || step === "profile")) advance("memories");
  }, [running, step, advance]);
  const roleCreated = useCallback(() => {
    if (!progress.current.running) return;
    persist({ step: "create", status: "completed" });
    setRunning(false);
  }, [persist]);
  const start = (replay: boolean) => {
    started.current = true;
    replaying.current = replay;
    const next = replay ? "name" : state?.step || step;
    setStep(next); setPart(0); setMuted(false); setRunning(true);
    if (!replay && (state?.paused || pending.current?.paused)) persist({ paused: false });
    navigate(guideRouteFor(next));
  };
  const pause = () => {
    persist({ step, paused: true });
    setRunning(false);
  };
  const stop = () => {
    persist({ step, status: "dismissed" });
    setRunning(false);
  };
  const next = () => {
    if (step === "name" || step === "avatar" || step === "timezone") saved(step);
    else if (step === "role" && pathname !== "/workshop") setMuted(true);
    else if (step === "role" || step === "profile") {
      if (part < 2) setPart(part + 1);
      else setMuted(true);
    } else if (step === "memories") {
      if (part < 2) setPart(part + 1);
      else advance("create");
    } else { stop(); navigate("/chat"); }
  };
  const retry = () => pending.current ? void flush() : setReadKey(value => value + 1);

  return <GuideContext.Provider value={{ state, error, running, step, openGuide: () => start(false), replay: () => start(true), retry, saved, workshopStage, roleCreated }}>
    {children}
    {running && <GuideSpotlight step={step} part={part} muted={muted} error={error} onRetry={retry}
      onNext={next} onStop={stop} onPause={pause} onResume={() => setMuted(false)} />}
  </GuideContext.Provider>;
}
