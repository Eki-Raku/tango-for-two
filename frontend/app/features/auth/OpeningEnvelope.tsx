import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { useLocation, useNavigate } from "react-router";

import { publicBrand } from "~/branding/publicBrand";
import T2Mark from "~/components/branding/T2Mark";
import AppSplashScreen from "~/components/loading/AppSplashScreen";
import { useSceneCut } from "~/components/transition/SceneCut";
import { useChatViewport } from "~/hooks/useChatViewport";
import { T2Button } from "~/components/ui/t2-button";
import { useAuthStore } from "~/stores";
import { UnifiedAuthForm } from "./UnifiedAuthForm";
import { resolveRequestedPath, type UnifiedAuthIntent } from "./useUnifiedAuthFlow";

declare const __T2_APP_VERSION__: string;

export type EnvelopeFace = "front" | "back";

function formatPressingDateParts(now: Date): { year: string; monthDay: string } {
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return { year, monthDay: `${month}${day}` };
}

function formatPressingVersion(): string {
  const raw = typeof __T2_APP_VERSION__ === "string" && __T2_APP_VERSION__.trim()
    ? __T2_APP_VERSION__.trim()
    : "0.1.0";
  return raw.replace(/\./g, "-");
}

/**
 * 标题与登录共用一张唱片封套；保留表单实例与验证码冷却。
 * /login、/register 直接打开表单，登录成功后回到 state.from。
 */
export function OpeningEnvelope({ initialFace = "front", initialIntent }: {
  initialFace?: EnvelopeFace;
  initialIntent?: UnifiedAuthIntent;
}) {
  const { cutTo } = useSceneCut();
  const location = useLocation();
  const navigate = useNavigate();
  const hydrate = useAuthStore((state) => state.hydrate);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const authHydrated = useAuthStore((state) => state.hydrated);
  const authStatus = useAuthStore((state) => state.status);
  const authError = useAuthStore((state) => state.error);
  const [face, setFace] = useState<EnvelopeFace>(initialFace);
  const [pendingOpen, setPendingOpen] = useState(false);
  const [pressingDate, setPressingDate] = useState(() => formatPressingDateParts(new Date()));
  const pressingVersion = formatPressingVersion();
  const openButtonRef = useRef<HTMLButtonElement | null>(null);
  const openingRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setPressingDate(formatPressingDateParts(new Date()));
  }, []);
  const changeFace = useCallback((next: EnvelopeFace) => {
    setFace(next);
  }, []);
  const requestedPath = resolveRequestedPath(location.state?.from);
  const ceremony = new URLSearchParams(location.search).get("ceremony") === "1";
  const signedIn = authHydrated && isAuthenticated;
  useChatViewport(openingRef, authHydrated && authStatus !== "hydrating" && authStatus !== "unavailable");

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  useEffect(() => {
    if (face === "front" && authHydrated && isAuthenticated && !ceremony) {
      navigate("/chat", { replace: true });
    }
  }, [authHydrated, ceremony, face, isAuthenticated, navigate]);

  // 背面朝上时一旦确认已登录（进页前就已登录，或刚验证成功），只跳一次。
  useEffect(() => {
    if (face === "back" && authHydrated && isAuthenticated) {
      navigate(requestedPath, { replace: true });
    }
  }, [authHydrated, face, isAuthenticated, navigate, requestedPath]);

  /** 已登录直接进联络；未登录进入验证。 */
  const openEnvelope = useCallback(() => {
    if (authStatus === "unavailable" || authStatus === "hydrating") return;
    if (!authHydrated) {
      setPendingOpen(true);
      return;
    }
    if (isAuthenticated) cutTo("/chat");
    else changeFace("back");
  }, [authHydrated, authStatus, changeFace, cutTo, isAuthenticated]);

  useEffect(() => {
    if (!pendingOpen || !authHydrated) return;
    setPendingOpen(false);
    openEnvelope();
  }, [authHydrated, openEnvelope, pendingOpen]);

  useEffect(() => {
    openingRef.current?.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [face]);

  /** 返回标题时恢复主按钮焦点。 */
  const closeEnvelope = useCallback(() => {
    changeFace("front");
    window.setTimeout(() => openButtonRef.current?.focus({ preventScroll: true }), 80);
  }, [changeFace]);

  useEffect(() => {
    const handleKeydown = (event: KeyboardEvent) => {
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      if (face === "back") {
        if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); closeEnvelope(); }
        return;
      }
    };
    document.addEventListener("keydown", handleKeydown);
    return () => document.removeEventListener("keydown", handleKeydown);
  }, [closeEnvelope, face, openEnvelope]);

  if (authStatus === "unavailable") {
    return (
      <main className="relative flex h-[100dvh] flex-col items-center justify-center gap-4 bg-[image:var(--hero-mesh-bg)] px-6 text-center">
        <p className="text-sm text-muted-foreground" role="status">
          {authError?.message || "暂时无法连接服务"}
        </p>
        <T2Button type="button" variant="secondary" onClick={() => void hydrate()}>
          重试
        </T2Button>
      </main>
    );
  }

  if (!authHydrated || authStatus === "hydrating" || (face === "front" && isAuthenticated && !ceremony)) {
    return <AppSplashScreen />;
  }

  return (
    <main ref={openingRef} className="t2-opening" data-face={face}>
      <div className="t2-entry">
        <div className="t2-entry-art" aria-hidden="true">
          <div className="t2-entry-record">
            <div className="t2-entry-record-label">
              <T2Mark variant="white" alt="" />
              <i />
            </div>
          </div>
          <div className="t2-entry-jacket-wrap">
            <div className="t2-entry-inner-lip" />
            <div className="t2-entry-sleeve">
              <div className="t2-entry-obi">
                <div className="t2-entry-obi-top">
                  <span className="t2-entry-obi-mark" />
                  <span className="t2-entry-side">{face === "front" ? "SIDE A" : "SIDE B"}</span>
                  <span className="t2-entry-obi-rule" />
                </div>
                <div className="t2-entry-obi-meta">
                  <span className="t2-entry-obi-year">{pressingDate.year}</span>
                  <span className="t2-entry-obi-md">{pressingDate.monthDay}</span>
                  <span className="t2-entry-obi-ver">{pressingVersion}</span>
                </div>
              </div>
              <div className="t2-entry-sleeve-main">
                <span className="t2-entry-sleeve-title">{publicBrand.public_name.toUpperCase()}</span>
                <div className="t2-entry-duet"><i /><i /></div>
                <span className="t2-entry-seal" />
              </div>
            </div>
          </div>
        </div>
        <div className="t2-entry-content">
          <h1 id="opening-title" className="t2-entry-brand"><span className="app-brand-wordmark" role="img" aria-label={publicBrand.public_name} /></h1>
          <div className="t2-entry-pages">
          <section
            className="t2-entry-face t2-entry-title"
            aria-labelledby="opening-title"
            aria-hidden={face !== "front"}
            inert={face !== "front"}
          >
              <T2Button
                ref={openButtonRef}
                type="button"
                className="t2-entry-start"
                size="lg"
                onClick={openEnvelope}
              >
                {signedIn ? "进入" : "登录或注册"}<ArrowUpRight aria-hidden="true" className="size-5" />
              </T2Button>
          </section>
          <section
            className="t2-entry-face t2-entry-auth"
            aria-labelledby="auth-title"
            aria-hidden={face !== "back"}
            inert={face !== "back"}
          >
            <UnifiedAuthForm active={face === "back"} initialIntent={initialIntent} onBack={closeEnvelope} />
          </section>
          </div>
        </div>
      </div>
    </main>
  );
}
