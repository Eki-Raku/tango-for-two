import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { systemApi } from "~/lib/api/system";
import { roleApi } from "~/lib/api/role";
import { localGameReadsEnabled } from "~/lib/api/transport";
import { LOCAL_CHAT_ROLE_EVENT, readLocalChatRole } from "~/lib/api/local-chat";
import { waitForNativeGameSession } from "~/lib/native-game-auth";
import { normalizeBackendScope } from "~/lib/runtime-config-core";
import { useAuthStore } from "~/stores/authStore";
import { useRoleStore } from "~/stores/roleStore";
import { currentAccountScopeKey } from "~/lib/account-scope";
import { AUTH_SESSION_CHANGED_EVENT } from "~/lib/auth-tokens";
import { clearPrivateAssetScope, resolveScopedAssetUrl } from "~/lib/private-assets";
import {
  DEFAULT_RUNTIME_CONFIG,
  getRuntimeConfig,
  loadRuntimeConfig,
  persistRuntimeConfig,
  type RuntimeConfig,
} from "~/lib/runtime-config";

const useClientLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
let remoteHydratedKey = "";
const REMOTE_RETRY_DELAYS_MS = [750, 2_000, 5_000, 15_000, 30_000] as const;

function remoteRetryDelay(attempt: number): number {
  return REMOTE_RETRY_DELAYS_MS[Math.min(Math.max(0, attempt), REMOTE_RETRY_DELAYS_MS.length - 1)];
}

type AppConfigValue = RuntimeConfig & {
  remoteReady: boolean;
  runtimeResolved: boolean;
  accountConfigHydrated: boolean;
  backendReachable: boolean;
  reconnecting: boolean;
  configReconnecting: boolean;
  sseReconnecting: boolean;
  sseConnected: boolean;
};
type AppConfigProviderProps = {
  children: ReactNode;
  sessionKey: string;
  earlyRuntimeConfig?: Promise<unknown>;
};
type PresentationAssets = {
  scopeKey: string;
  avatarUrl: string;
  chatBackgroundUrl: string;
};
type LocalRoleConfig = Pick<RuntimeConfig, "roleId" | "roleName" | "companionName"> & { scopeKey: string };

const EMPTY_PRESENTATION_ASSETS: PresentationAssets = {
  scopeKey: "",
  avatarUrl: "",
  chatBackgroundUrl: "",
};

const AppConfigContext = createContext<AppConfigValue | null>(null);

function runtimeProbe(event: string, details: Record<string, unknown> = {}) {
  if (!import.meta.env.DEV) return;
  console.debug(`[t2-runtime] ${event} ${JSON.stringify(details)}`);
}

function getRemoteHydrationKey(runtime: RuntimeConfig, sessionKey: string) {
  return `${runtime.backendPath || "no-backend"}::${sessionKey || "anonymous"}`;
}

export function AppConfigProvider({ children, sessionKey, earlyRuntimeConfig }: AppConfigProviderProps) {
  const [config, setConfig] = useState<RuntimeConfig>(DEFAULT_RUNTIME_CONFIG);
  const [remoteReady, setRemoteReady] = useState(false);
  const [runtimeResolved, setRuntimeResolved] = useState(false);
  const [accountConfigHydrated, setAccountConfigHydrated] = useState(false);
  const [backendReachable, setBackendReachable] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [sseReconnecting, setSseReconnecting] = useState(false);
  const [assetGeneration, setAssetGeneration] = useState(0);
  const [localRole, setLocalRole] = useState<LocalRoleConfig | null>(null);
  const [remoteRetryAttempt, setRemoteRetryAttempt] = useState(0);
  const [presentationAssets, setPresentationAssets] = useState<PresentationAssets>(
    EMPTY_PRESENTATION_ASSETS,
  );
  const lastRemoteSnapshotKeyRef = useRef("");
  const assetScopeRef = useRef<{ backendPath: string; sessionKey: string } | null>(null);

  useClientLayoutEffect(() => {
    let cancelled = false;
    runtimeProbe("bootstrap.start");
    const sync = () => {
      if (!cancelled) {
        setConfig(getRuntimeConfig());
      }
    };
    sync();
    setRemoteReady(false);
    setAccountConfigHydrated(false);
    setBackendReachable(false);
    setReconnecting(false);
    const loadPromise = earlyRuntimeConfig ?? loadRuntimeConfig();
    void loadPromise.finally(() => {
      if (cancelled) return;
      sync();
      setRuntimeResolved(true);
    });
    window.addEventListener("app-config-changed", sync);
    window.addEventListener("storage", sync);
    return () => {
      cancelled = true;
      window.removeEventListener("app-config-changed", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  useEffect(() => {
    if (!localGameReadsEnabled()) return;
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ backendPath: string; accountId: string; roleId: number }>).detail;
      if (detail?.accountId === sessionKey && normalizeBackendScope(detail.backendPath) === normalizeBackendScope(config.backendPath)) {
        setRemoteRetryAttempt(attempt => attempt + 1);
      }
    };
    window.addEventListener(LOCAL_CHAT_ROLE_EVENT, changed);
    return () => window.removeEventListener(LOCAL_CHAT_ROLE_EVENT, changed);
  }, [config.backendPath, sessionKey]);

  useEffect(() => {
    const invalidate = () => {
      const runtime = getRuntimeConfig();
      // Session replacement is a real scope boundary; ordinary retries are
      // not.  Only this path may revoke the prior account's object URLs.
      clearPrivateAssetScope(runtime.backendPath, sessionKey);
      remoteHydratedKey = "";
      setPresentationAssets(EMPTY_PRESENTATION_ASSETS);
      setAccountConfigHydrated(false);
      setBackendReachable(false);
      setReconnecting(false);
      setSseConnected(false);
      setSseReconnecting(false);
      lastRemoteSnapshotKeyRef.current = "";
      setAssetGeneration((current) => current + 1);
      setRemoteRetryAttempt(0);
    };
    window.addEventListener(AUTH_SESSION_CHANGED_EVENT, invalidate);
    return () => window.removeEventListener(AUTH_SESSION_CHANGED_EVENT, invalidate);
  }, [sessionKey]);

  useEffect(() => {
    if (!runtimeResolved) {
      setRemoteReady(false);
      setAccountConfigHydrated(false);
      setBackendReachable(false);
      setReconnecting(false);
      setPresentationAssets(EMPTY_PRESENTATION_ASSETS);
      return;
    }

    const runtime = getRuntimeConfig();
    if (!sessionKey) {
      remoteHydratedKey = "";
      setRemoteReady(false);
      setAccountConfigHydrated(false);
      setBackendReachable(false);
      setReconnecting(false);
      setPresentationAssets(EMPTY_PRESENTATION_ASSETS);
      runtimeProbe("bootstrap.waiting-for-session", { mode: runtime.mode });
      return;
    }

    if (!runtime.backendPath) {
      remoteHydratedKey = "";
      setRemoteReady(false);
      setAccountConfigHydrated(false);
      setBackendReachable(false);
      setReconnecting(false);
      setPresentationAssets(EMPTY_PRESENTATION_ASSETS);
      runtimeProbe("bootstrap.backend-unconfigured", { mode: runtime.mode });
      return;
    }

    const remoteSnapshotKey = getRemoteHydrationKey(runtime, sessionKey);
    const previousAssetScope = assetScopeRef.current;
    if (
      previousAssetScope
      && (previousAssetScope.backendPath !== runtime.backendPath || previousAssetScope.sessionKey !== sessionKey)
    ) {
      clearPrivateAssetScope(previousAssetScope.backendPath, previousAssetScope.sessionKey);
    }
    assetScopeRef.current = { backendPath: runtime.backendPath, sessionKey };
    const nextKey = `${remoteSnapshotKey}::${assetGeneration}`;
    const hasCachedRemoteSnapshot = lastRemoteSnapshotKeyRef.current === remoteSnapshotKey;
    let cancelled = false;
    let completed = false;
    let retryTimer: number | undefined;
    const controller = new AbortController();
    remoteHydratedKey = nextKey;
    if (!hasCachedRemoteSnapshot) {
      setRemoteReady(false);
      setAccountConfigHydrated(false);
      setBackendReachable(false);
      setPresentationAssets({
        scopeKey: nextKey,
        avatarUrl: "",
        chatBackgroundUrl: "",
      });
    }
    setReconnecting(true);
    setSseConnected(false);
    runtimeProbe("remote.refresh", {
      mode: runtime.mode,
      backendHost: new URL(runtime.backendPath).host,
      sessionScoped: true,
    });

    void (async () => {
      try {
        const local = localGameReadsEnabled();
        const remote = local ? await (async () => {
          await waitForNativeGameSession();
          controller.signal.throwIfAborted();
          const roles = (await roleApi.fetchList(runtime.backendPath)).filter(role => !role.archived_at);
          const roleId = readLocalChatRole(runtime.backendPath, sessionKey);
          const selected = roles.find(role => role.role_id === roleId) ?? roles[0];
          return { role_id: selected?.role_id ?? 0, role_name: selected?.role_name, companion_name: "" };
        })() : await systemApi.fetchLocalConfig(runtime.backendPath, controller.signal);
        if (cancelled || controller.signal.aborted || !remote) return;

        const patch: Partial<RuntimeConfig> = {};
        const remoteRoleId = Number(remote.role_id);

        if (remoteRoleId) {
          patch.roleId = remoteRoleId;
          patch.roleName = remote.role_name ? String(remote.role_name) : runtime.roleName;
        } else if (runtime.roleId > 0 || local) {
          patch.roleId = 0;
          patch.roleName = "未选择角色";
        }

        if ("companion_name" in remote) {
          patch.companionName = remoteRoleId ? String(remote.companion_name ?? "").trim() : "";
        }

        if ("theme" in remote && (remote.theme === "light" || remote.theme === "dark" || remote.theme === "system")) {
          patch.theme = remote.theme;
        }

        if (cancelled || controller.signal.aborted) return;
        if (local) {
          setLocalRole({
            scopeKey: nextKey,
            roleId: remoteRoleId,
            roleName: remoteRoleId ? String(remote.role_name || "未选择角色") : "未选择角色",
            companionName: "",
          });
        } else if (Object.keys(patch).length > 0) {
          persistRuntimeConfig(patch);
        }

        const avatarReference = "avatar_url" in remote ? remote.avatar_url : "";
        const backgroundReference = "chat_background_url" in remote
          ? remote.chat_background_url
          : "";
        const [avatarUrl, chatBackgroundUrl] = await Promise.all([
          resolveScopedAssetUrl(
            avatarReference,
            runtime.backendPath,
            sessionKey,
            fetch,
            controller.signal,
          ).catch(() => ""),
          resolveScopedAssetUrl(
            backgroundReference,
            runtime.backendPath,
            sessionKey,
            fetch,
            controller.signal,
          ).catch(() => ""),
        ]);
        if (cancelled || controller.signal.aborted || remoteHydratedKey !== nextKey) return;
        setPresentationAssets({ scopeKey: nextKey, avatarUrl, chatBackgroundUrl });
        setAccountConfigHydrated(true);
        setBackendReachable(true);
        setReconnecting(false);
        setRemoteReady(true);
        lastRemoteSnapshotKeyRef.current = remoteSnapshotKey;
        setRemoteRetryAttempt(0);
        runtimeProbe("bootstrap.ready", {
          mode: runtime.mode,
          backendHost: new URL(runtime.backendPath).host,
          source: local ? "native" : "remote",
        });
      } catch {
        if (!cancelled && !controller.signal.aborted && remoteHydratedKey === nextKey) {
          remoteHydratedKey = "";
          if (!hasCachedRemoteSnapshot) {
            setPresentationAssets(EMPTY_PRESENTATION_ASSETS);
            setAccountConfigHydrated(false);
            setBackendReachable(false);
          }
          setReconnecting(true);
          if (!hasCachedRemoteSnapshot) setRemoteReady(false);
          const retryDelay = remoteRetryDelay(remoteRetryAttempt);
          retryTimer = window.setTimeout(() => {
            if (!cancelled) setRemoteRetryAttempt((attempt) => attempt + 1);
          }, retryDelay);
          runtimeProbe("bootstrap.unreachable", {
            mode: runtime.mode,
            backendHost: new URL(runtime.backendPath).host,
          });
        }
      } finally {
        completed = true;
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      if (!completed && remoteHydratedKey === nextKey) {
        remoteHydratedKey = "";
      }
    };
  }, [assetGeneration, config.backendPath, remoteRetryAttempt, runtimeResolved, sessionKey]);

  useEffect(() => {
    const retryImmediately = () => {
      if (!runtimeResolved || !sessionKey) return;
      if (!getRuntimeConfig().backendPath) { void loadRuntimeConfig(); return; }
      if (backendReachable && !reconnecting) return;
      setRemoteRetryAttempt((attempt) => attempt + 1);
    };
    window.addEventListener("online", retryImmediately);
    window.addEventListener("focus", retryImmediately);
    window.addEventListener("t2-runtime-retry", retryImmediately);
    return () => {
      window.removeEventListener("online", retryImmediately);
      window.removeEventListener("focus", retryImmediately);
      window.removeEventListener("t2-runtime-retry", retryImmediately);
    };
  }, [backendReachable, reconnecting, runtimeResolved, sessionKey]);

  useEffect(() => {
    const syncSseState = (event: Event) => {
      const detail = (event as CustomEvent<{ connected?: boolean; reconnecting?: boolean }>).detail;
      setSseConnected(Boolean(detail?.connected));
      setSseReconnecting(Boolean(detail?.reconnecting));
    };
    window.addEventListener("t2-sse-connection-state", syncSseState);
    return () => window.removeEventListener("t2-sse-connection-state", syncSseState);
  }, []);

  const presentationScopeKey = runtimeResolved && config.backendPath && sessionKey
    ? `${getRemoteHydrationKey(config, sessionKey)}::${assetGeneration}`
    : "";
  const scopedPresentationAssets = presentationAssets.scopeKey === presentationScopeKey
    ? presentationAssets
    : EMPTY_PRESENTATION_ASSETS;

  const accountName = useAuthStore(state => state.user?.user_name);
  const rosterScope = currentAccountScopeKey(config.backendPath, sessionKey);
  const roster = useRoleStore(state => rosterScope && state.verifiedRosterScope === rosterScope ? state.roles : null);
  // 通用配置事件可能在唤醒时刷新主题。本机角色由当前会话范围的 SQLite 读取结果决定。
  let roleConfig: Pick<RuntimeConfig, "roleId" | "roleName" | "companionName"> = localGameReadsEnabled()
    ? localRole?.scopeKey === presentationScopeKey ? localRole : DEFAULT_RUNTIME_CONFIG
    : config;
  if (localGameReadsEnabled() && roster) {
    const available = roster.filter(role => !role.archived_at);
    const selected = available.find(role => role.role_id === roleConfig.roleId) ?? available[0];
    roleConfig = selected ? { roleId: selected.role_id, roleName: selected.role_name, companionName: "" } : DEFAULT_RUNTIME_CONFIG;
  }
  return createElement(
    AppConfigContext.Provider,
    {
      value: {
        ...config,
        roleId: roleConfig.roleId,
        roleName: roleConfig.roleName,
        companionName: roleConfig.companionName.trim() || accountName?.trim() || "你",
        avatarUrl: scopedPresentationAssets.avatarUrl,
        chatBackgroundUrl: scopedPresentationAssets.chatBackgroundUrl,
        remoteReady,
        runtimeResolved,
        accountConfigHydrated,
        backendReachable,
        reconnecting: reconnecting || sseReconnecting,
        configReconnecting: reconnecting,
        sseReconnecting,
        sseConnected,
      },
    },
    children,
  );
}

export function useAppConfig(): AppConfigValue {
  const value = useContext(AppConfigContext);
  if (!value) {
    throw new Error("useAppConfig must be used within AppConfigProvider");
  }
  return value;
}
