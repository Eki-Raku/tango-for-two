import { Search } from "lucide-react";
import { useChatSearchMode } from "~/components/chat/chatSearchMode";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router";

import { compactRoleStatusLabel, resolveRoleDayPhase } from "~/components/layout/roleStatusLabel";
import { ChatRoleNotch } from "~/components/layout/ChatRoleNotch";
import { publicBrand } from "~/branding/publicBrand";
import { ChatActivitySheet } from "~/pages/Chat/ChatActivitySheet";
import { useChatLifeSnapshot } from "~/pages/Chat/useChatLifeSnapshot";
import AppSplashScreen from "~/components/loading/AppSplashScreen";
import { MemoryDiaryNavigation } from "~/features/memory/MemoryDiaryNavigation";
import { CompanionBottomNav, CompanionNavigation } from "~/components/navigation/CompanionNavigation";
import { SceneCutProvider, SceneContent } from "~/components/transition/SceneCut";
import { UnsavedChangesProvider } from "~/components/transition/UnsavedChangesProvider";
import { T2Button } from "~/components/ui/t2-button";
import { GuideProvider } from "~/features/onboarding/GuideProvider";
import { AccessProvider, AccessRouteBoundary, useAccess } from "~/features/access/AccessProvider";
import { AccountClosingScreen } from "~/features/account-data/AccountClosingScreen";

import { AppConfigProvider, useAppConfig } from "~/hooks/useAppConfig";
import { AccountRealtimeProvider } from "~/realtime/AccountRealtimeProvider";
import { useWebPushSync } from "~/realtime/useWebPushSync";
import { loadRuntimeConfig } from "~/lib/runtime-config";
import { useAppliedRoleMedia } from "~/hooks/useAppliedRoleMedia";
import { useChatViewport } from "~/hooks/useChatViewport";
import { useWorkflowMotion } from "~/features/motion/useWorkflowMotion";
import { createAccountSessionKey, selectCurrentAuthSessionId } from "~/lib/account-scope";
import { localGameReadsEnabled } from "~/lib/api/transport";
import { AndroidOnlinePushProvider } from "~/pages/OnlineGame/AndroidOnlinePush";
import { isNativeGame } from "~/lib/native-game-runtime";
import {
  selectAuthHydrated,
  selectAuthStatus,
  selectAuthUser,
  selectIsAuthenticated,
  selectIsRoleTyping,
  selectRolePresence,
  useAuthStore,
  useChatStore,
  useRoleStore,
} from "~/stores";

// Start loading runtime config as early as possible (module evaluation time),
// so it runs in parallel with auth hydration instead of sequentially after it.
const earlyRuntimeConfigPromise = loadRuntimeConfig();

export default function MainLayout() {
  return <AuthenticatedAppShell />;
}

function AuthenticatedAppShell() {
  const user = useAuthStore(selectAuthUser);
  const isAuthenticated = useAuthStore(selectIsAuthenticated);
  const authHydrated = useAuthStore(selectAuthHydrated);
  const authStatus = useAuthStore(selectAuthStatus);
  const authError = useAuthStore((state) => state.error);
  const hydrateAuth = useAuthStore((state) => state.hydrate);
  const loadProfile = useAuthStore((state) => state.loadProfile);
  const location = useLocation();
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  useEffect(() => {
    void hydrateAuth();
  }, [hydrateAuth]);

  useEffect(() => {
    if (!isNativeGame() || !isAuthenticated) return;
    const revalidate = () => { if (document.visibilityState === "visible") void loadProfile(); };
    window.addEventListener("online", revalidate);
    document.addEventListener("visibilitychange", revalidate);
    return () => {
      window.removeEventListener("online", revalidate);
      document.removeEventListener("visibilitychange", revalidate);
    };
  }, [isAuthenticated, loadProfile]);

  useEffect(() => {
    if (!authHydrated) return;
    if (isAuthenticated) return;
    if (authStatus !== "anonymous") return;
    const from = `${location.pathname}${location.search}${location.hash}`;
    navigateRef.current("/login", { replace: true, state: { from } });
  }, [authHydrated, authStatus, isAuthenticated, location.hash, location.pathname, location.search]);


  if (isNativeGame() && authStatus === "loading" && !isAuthenticated && authError) {
    return <div className="grid h-[100dvh] place-content-center gap-4 px-6" role="alert">
      <p>{authError.message}</p>
      <T2Button variant="secondary" onClick={() => void useAuthStore.getState().logout().catch(() => {})}>重试退出</T2Button>
    </div>;
  }

  if (authStatus === "unavailable") {
    return (
      <div className="relative flex h-[100dvh] flex-col items-center justify-center gap-4 bg-[image:var(--hero-mesh-bg)] px-6 text-center">
        <p className="text-sm text-muted-foreground">{authError?.message || "暂时无法连接服务"}</p>
        <T2Button type="button" variant="secondary" onClick={() => void hydrateAuth()}>
          重试
        </T2Button>
      </div>
    );
  }

  if (
    !authHydrated
    || !isAuthenticated
    || !user
  ) {
    return <AppSplashScreen />;
  }

  // 冷静期账号的业务接口全部关闭，不进入访问控制与实时连接。
  if (user.account_status === "closing") return <AccountClosingScreen />;
  if (isNativeGame() && (user.account_status !== "active" || !user.is_active)) return <div
    className="grid h-[100dvh] place-content-center px-6" role="alert">
    <p>当前账号无法使用游戏。</p>
    <T2Button variant="ghost" onClick={() => void useAuthStore.getState().logout()}>退出登录</T2Button>
  </div>;

  return (
    <AppConfigProvider sessionKey={user.user_id} earlyRuntimeConfig={earlyRuntimeConfigPromise}>
      <AccessProvider>
      <AccountRealtimeProvider>
        <AndroidOnlinePushProvider key={user.user_id}>
          <GuideProvider>
            <MainLayoutContent />
          </GuideProvider>
        </AndroidOnlinePushProvider>
      </AccountRealtimeProvider>
      </AccessProvider>
    </AppConfigProvider>
  );
}

function MainLayoutContent() {
  const config = useAppConfig();
  const searchActive = useChatSearchMode(state => state.active);
  const access = useAccess();
  const canReadRoles = ["roles.view", "roles.edit.view", "chat.view", "capabilities.view", "workshop.view",
    "memories.view", "diary.view", "events.view", "tasks.view"].some(access.can);
  useAppliedRoleMedia(config.backendPath, config.remoteReady && canReadRoles);
  const user = useAuthStore(selectAuthUser);
  const authSessionId = useAuthStore(selectCurrentAuthSessionId);
  const presenceMatchesRole = useChatStore(state => (state.requestedRoleId ?? state.loadedRoleId) === config.roleId);
  const isRoleTyping = useChatStore(selectIsRoleTyping) && presenceMatchesRole;
  const rolePresence = useChatStore(selectRolePresence);
  const roles = useRoleStore(state => state.roles);
  const rosterScope = createAccountSessionKey({ backendPath: config.backendPath, accountId: user?.user_id, sessionId: authSessionId });
  const rosterVerified = useRoleStore(state => Boolean(rosterScope && state.verifiedRosterScope === rosterScope));
  const totalUnread = useChatStore((state) => Object.entries(state.unreadByRoleId)
    .reduce((sum, [roleId, count]) => {
      const role = roles.find(item => item.role_id === Number(roleId));
      return role?.archived_at || (rosterVerified && !role) ? sum : sum + count;
    }, 0));
  const reducedMotion = useReducedMotion();
  const location = useLocation();

  const workflowRef = useRef<HTMLDivElement | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const isMemoryDiary = location.pathname === "/memory" || location.pathname === "/diary";
  const isChatPage = location.pathname === "/" || location.pathname.startsWith("/chat");
  const local = localGameReadsEnabled();
  const readLife = !local && ((isChatPage && access.can("chat.view"))
    || (location.pathname === "/schedule" && access.can("events.view")));
  const life = useChatLifeSnapshot({ accountId: user?.user_id || "", backendPath: config.backendPath,
    roleId: config.roleId, remoteReady: config.remoteReady && readLife });
  const roleLabel = hydrated
    ? (!config.remoteReady
      ? "···"
      : config.roleName || "未选角色")
    : "···";
  const roleStatusKind = isRoleTyping ? "typing" : presenceMatchesRole ? rolePresence.kind : "unknown";
  const roleStatusLabel = compactRoleStatusLabel({
    connected: config.remoteReady, kind: roleStatusKind,
  });
  const dayPhase = resolveRoleDayPhase(life.lifeSnapshot?.role_local_time);

  useEffect(() => {
    setHydrated(true);
  }, []);
  useWebPushSync({ backendPath: config.backendPath, ready: !local && config.remoteReady && access.can("chat.view"),
    currentRoleId: Number(config.roleId || 0) });
  useChatViewport(workflowRef, isChatPage);
  useWorkflowMotion(workflowRef, "app-enter", [], true);

  return (
    <SceneCutProvider scope={JSON.stringify([user?.user_id, authSessionId, config.backendPath, config.roleId])}>
    <UnsavedChangesProvider>
    <div ref={workflowRef} data-workflow-motion="scope" data-workflow-phase="app-enter" data-page={isChatPage ? "chat" : "content"} data-role-dayphase={dayPhase.phase} data-chat-search={isChatPage && searchActive || undefined} className="app-viewport-shell relative isolate flex h-[100dvh] flex-col overflow-hidden">
      {/* D5 公理 A：主屏保持纯净现代通讯工具感，12:17 立绘默认隐藏于公共背景并收归私密档案抽屉 */}
      {isChatPage && config.chatBackgroundUrl ? (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-0 bg-cover bg-center bg-no-repeat opacity-0"
          style={{ backgroundImage: `url(${JSON.stringify(config.chatBackgroundUrl)})` }}
        />
      ) : null}

      {/* ── Top Fade ── */}
      <div className="pointer-events-none fixed inset-x-0 top-0 z-[5] h-[var(--app-top-clearance)] top-fade" />

      <div className={isChatPage ? "chat-topbar" : "contents"} data-role-dayphase={dayPhase.phase}>
      {/* ── Chat Role Notch ── */}
      <AnimatePresence>
          <motion.div
            className="chat-role-anchor t2-motion-safe"
            initial={reducedMotion ? { opacity: 0 } : { y: -42, opacity: 0 }}
            animate={reducedMotion ? { opacity: 1 } : { y: 0, opacity: 1 }}
            exit={reducedMotion ? { opacity: 0 } : { y: -42, opacity: 0 }}
            transition={{
              y: { duration: 0.2, ease: [0.22, 1, 0.36, 1] },
              opacity: { duration: 0.15, ease: "easeOut" },
            }}
          >
            {isChatPage && access.can("chat.view") && config.roleId ? (
              <ChatRoleNotch key={JSON.stringify([user?.user_id, authSessionId, config.backendPath, config.roleId])}
                name={roleLabel} label={isRoleTyping ? roleStatusLabel : ""} kind={roleStatusKind} connected={config.remoteReady}>
                <ChatActivitySheet snapshot={life.lifeSnapshot} status={life.lifeSnapshotStatus}
                  roleId={config.roleId} roleName={roleLabel} isTyping={isRoleTyping} backendPath={config.backendPath}
                  displayTimezone={user?.display_timezone || user?.user_timezone || undefined} />
              </ChatRoleNotch>
            ) : (
              <div className="chat-role-notch" aria-label={publicBrand.public_name}>
                <img className="chat-role-notch-logo" src={publicBrand.logo_path} alt="" width={40} height={40} />
                <span className="app-brand-wordmark" role="img" aria-label={publicBrand.public_name} />
              </div>
            )}
          </motion.div>
      </AnimatePresence>


      <CompanionNavigation
        totalUnread={access.can("chat.view") ? totalUnread : 0}
        chatAction={isChatPage && access.can("chat.view") && config.roleId ? (
          <T2Button id="chat-history-entry" variant="ghost" size={null} className="chat-history-entry"
            aria-label="查找聊天记录" title="搜索" onClick={() => useChatSearchMode.getState().open()}>
            <Search className="size-5" aria-hidden="true" />
          </T2Button>
        ) : undefined}
      />

      {/* D4 1px 角色当地昼夜时间丝线 */}
      {isChatPage ? (
        <div
          aria-hidden="true"
          className="chat-dayphase-hairline"
          data-role-dayphase={dayPhase.phase}
          title={`角色当地时刻 · ${dayPhase.phaseLabel} ${dayPhase.clockText}`}
        />
      ) : null}
      </div>

      <main data-workflow-motion="item" className={access.nativeGame && access.cloudUnavailable ? "main-shell companion-main flex-col" : "main-shell companion-main"}>
        {access.nativeGame && access.cloudUnavailable && (
          <p role="status" className="shrink-0 px-4 pb-2 text-center text-xs text-muted-foreground">云服务暂不可达，可继续使用本机已有内容。</p>
        )}
        <div data-content-layout={isMemoryDiary ? "canvas" : "standard"} className={`app-content-frame h-full min-h-0 min-w-0 w-full${isMemoryDiary ? " memory-diary-frame" : ""}`}>
          <SceneContent><AccessRouteBoundary>{isMemoryDiary ? <>
            <div className="memory-diary-content" data-view={location.pathname.slice(1)}><Outlet context={life} /></div>
            <MemoryDiaryNavigation />
          </> : <Outlet context={life} />}</AccessRouteBoundary></SceneContent>
        </div>
      </main>
      <CompanionBottomNav totalUnread={access.can("chat.view") ? totalUnread : 0} />
    </div>
    </UnsavedChangesProvider>
    </SceneCutProvider>
  );
}
