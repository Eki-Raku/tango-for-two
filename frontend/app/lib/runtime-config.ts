import {
  DEFAULT_REMOTE_BACKEND_PATH,
  normalizeBackendPath,
  resolveBackendPath,
} from "~/lib/runtime-config-core";
import {
  sendNativeNotification,
  type NativeNotificationDelivery,
} from "~/lib/nativeNotifications";
import type { NotificationTarget } from "~/realtime/notificationTarget";
import { withThemeInk } from "~/lib/theme-ink";
import { getStoredAuthTokenSnapshot } from "~/lib/auth-tokens";
import { redSealStyle } from "~/design-system/styles/registry";

export type RuntimeConfig = {
  companionName: string;
  roleId: number;
  roleName: string;
  theme: "light" | "dark" | "system";
  avatarUrl: string;
  chatBackgroundUrl: string;
  backendPath: string;
  configurationError: string;
  mode: "web" | "desktop";
};

type RuntimeConfigPayload = {
  backendPath?: string;
  buildProfile?: "debug" | "release";
  transportPolicy?: "debug-http-explicit" | "release-https-required";
};

export type ThemePreference = RuntimeConfig["theme"];
export type ResolvedTheme = Exclude<ThemePreference, "system">;

const THEME_STORAGE_KEY = "theme";
const THEME_COOKIE_KEY = "t2_theme";
const THEME_QUERY = "(prefers-color-scheme: dark)";
const THEME_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;
const RUNTIME_CONFIG_URL = "/t2-config.json";
const BUILD_TIME_BACKEND_PATH = normalizeBackendPath(
  (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_T2_BACKEND_URL,
);

const runtimeConfigCache: RuntimeConfigPayload = {};
let runtimeConfigLoaded = false;
let runtimeConfigReadFailed = false;
let runtimeConfigPromise: Promise<RuntimeConfigPayload> | null = null;
let volatileTheme: ThemePreference | null = null;
type SelectedRole = Pick<RuntimeConfig, "roleId" | "roleName" | "companionName">;
let roleSelection: { session: string; value: SelectedRole } | null = null;

function currentRoleSession(backendPath: string): string {
  const session = getStoredAuthTokenSnapshot();
  return session.backendScope === normalizeBackendPath(backendPath) ? session.sessionId : "";
}

const readStorage = (key: string): string | null => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const writeStorage = (key: string, value: string): boolean => {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
};

export const DEFAULT_RUNTIME_CONFIG: RuntimeConfig = {
  companionName: "",
  roleId: 0,
  roleName: "未选择角色",
  theme: "system",
  avatarUrl: "",
  chatBackgroundUrl: "",
  backendPath: DEFAULT_REMOTE_BACKEND_PATH,
  configurationError: "",
  mode: "web",
};

export const isClient = () => typeof window !== "undefined";

export const isDesktopRuntime = () => {
  if (!isClient()) return false;
  return Boolean((window as typeof window & { __TAURI__?: unknown; __TAURI_INTERNALS__?: unknown }).__TAURI__ || (window as typeof window & { __TAURI__?: unknown; __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
};

const isThemePreference = (value: string | null): value is ThemePreference => {
  return value === "light" || value === "dark" || value === "system";
};

const readCookie = (key: string): string | null => {
  if (!isClient()) return null;
  try {
    const match = document.cookie.match(new RegExp(`(?:^|; )${key}=([^;]*)`));
    return match ? decodeURIComponent(match[1]) : null;
  } catch { return null; }
};

const writeCookie = (key: string, value: string) => {
  if (!isClient()) return;
  try {
    document.cookie = `${key}=${encodeURIComponent(value)}; path=/; max-age=${THEME_COOKIE_MAX_AGE}; SameSite=Lax`;
  } catch { /* Local storage already holds the preference. */ }
};

const getThemeMedia = () => {
  if (!isClient() || typeof window.matchMedia !== "function") {
    return null;
  }
  return window.matchMedia(THEME_QUERY);
};

export const getStoredThemePreference = (): ThemePreference => {
  if (!isClient()) {
    return DEFAULT_RUNTIME_CONFIG.theme;
  }
  const storedTheme = volatileTheme || readStorage(THEME_STORAGE_KEY)
    || readCookie(THEME_COOKIE_KEY)
    || document.documentElement.dataset.themePreference
    || null;
  return isThemePreference(storedTheme) ? storedTheme : "system";
};

/** 把用户偏好（浅色 / 深色 / 跟随系统）解析为实际生效的深浅模式。 */
export const resolveTheme = (
  theme: ThemePreference = getStoredThemePreference(),
): ResolvedTheme => {
  if (theme === "light" || theme === "dark") {
    return theme;
  }
  return getThemeMedia()?.matches ? "dark" : "light";
};

const persistThemePreference = (theme: ThemePreference) => {
  if (!isClient()) return false;
  const stored = writeStorage(THEME_STORAGE_KEY, theme);
  volatileTheme = stored ? null : theme;
  if (stored) writeCookie(THEME_COOKIE_KEY, theme);
  return stored;
};

/** T² 纸色底：首帧背景与风格包和 tokens.css 的 --t2-paper 保持一致，避免闪白/闪黑。 */
export const syncDocumentTheme = (
  theme: ThemePreference = getStoredThemePreference(),
): ResolvedTheme => {
  if (!isClient()) {
    return "light";
  }

  const resolvedTheme = resolveTheme(theme);
  const root = document.documentElement;
  root.classList.remove("light", "dark");
  root.classList.add(resolvedTheme);
  root.dataset.style = redSealStyle.id;
  root.dataset.themePreference = theme;
  root.dataset.resolvedTheme = resolvedTheme;
  root.dataset.themeReady = "true";
  root.style.colorScheme = resolvedTheme;
  root.style.backgroundColor = redSealStyle.paper[resolvedTheme];
  return resolvedTheme;
};

/**
 * Tauri 客户端在后台收到人性化分段时请求一条 OS 通知。
 * 返回原生权限/投递状态，由调用方决定是否向用户提示。
 */
export async function notifyHumanizedReply(
  title: string,
  body: string,
  target: NotificationTarget,
  silent = false,
): Promise<NativeNotificationDelivery> {
  if (!isClient() || !isDesktopRuntime()) return "unsupported";
  return sendNativeNotification(title, body, target, silent);
}

export async function loadRuntimeConfig(): Promise<RuntimeConfigPayload> {
  if (!isClient()) return {};
  if (runtimeConfigLoaded) return runtimeConfigCache;
  if (!runtimeConfigPromise) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    runtimeConfigPromise = fetch(RUNTIME_CONFIG_URL, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("运行配置读取失败");
        const payload = await response.json() as RuntimeConfigPayload;
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("运行配置格式无效");
        const backendPath = normalizeBackendPath(payload.backendPath);
        if (payload.backendPath && !backendPath) throw new Error("运行配置的后端地址无效");
        runtimeConfigCache.backendPath = backendPath || BUILD_TIME_BACKEND_PATH;
        runtimeConfigCache.buildProfile = payload.buildProfile;
        runtimeConfigCache.transportPolicy = payload.transportPolicy;
        runtimeConfigLoaded = Boolean(runtimeConfigCache.backendPath);
        runtimeConfigReadFailed = false;
        return runtimeConfigCache;
      })
      .catch(() => {
        runtimeConfigReadFailed = true;
        return runtimeConfigCache;
      })
      .finally(() => {
        clearTimeout(timeout);
        runtimeConfigPromise = null;
        window.dispatchEvent(new Event("app-config-changed"));
      });
  }
  return runtimeConfigPromise;
}

export const getRuntimeConfig = (): RuntimeConfig => {
  if (!isClient()) {
    return DEFAULT_RUNTIME_CONFIG;
  }

  const isDesktop = isDesktopRuntime();
  const backendPath = resolveBackendPath({
    isDesktop,
    allowDesktopLoopback:
      runtimeConfigCache.buildProfile === "debug"
      && runtimeConfigCache.transportPolicy === "debug-http-explicit",
    runtimeConfigBackendPath: runtimeConfigCache.backendPath || BUILD_TIME_BACKEND_PATH,
    location: { protocol: window.location.protocol, hostname: window.location.hostname },
  });
  const session = currentRoleSession(backendPath);
  if (roleSelection?.session !== session) roleSelection = null;
  const selectedRole = roleSelection?.value;

  return {
    companionName: selectedRole?.companionName ?? DEFAULT_RUNTIME_CONFIG.companionName,
    roleId: selectedRole?.roleId ?? DEFAULT_RUNTIME_CONFIG.roleId,
    roleName: selectedRole?.roleName ?? DEFAULT_RUNTIME_CONFIG.roleName,
    theme: getStoredThemePreference(),
    avatarUrl: DEFAULT_RUNTIME_CONFIG.avatarUrl,
    chatBackgroundUrl: DEFAULT_RUNTIME_CONFIG.chatBackgroundUrl,
    backendPath,
    configurationError: backendPath ? "" : runtimeConfigReadFailed
      ? "暂时无法读取运行配置，请重试" : "未配置远端服务地址，请联系管理员更新运行时配置",
    mode: isDesktop ? "desktop" : "web",
  };
};

/** 切换深浅偏好并持久化；persisted=false 表示存储不可用，仅本次会话生效。 */
export const applyTheme = (theme: ThemePreference, options?: { animate?: boolean }) => {
  if (!isClient()) {
    return { resolvedTheme: "light" as const, persisted: false };
  }
  const domResolved = document.documentElement.dataset.resolvedTheme as ResolvedTheme | undefined;
  const persisted = persistThemePreference(theme);
  const resolvedTheme = resolveTheme(theme);
  const changes = domResolved !== resolvedTheme;
  // 明暗实际变化时以滴墨晕染揭开新主题，回调读取最新持久偏好防止连点倒转。
  withThemeInk(() => { syncDocumentTheme(getStoredThemePreference()); }, changes, options);
  window.dispatchEvent(new Event("app-config-changed"));
  return { resolvedTheme, persisted };
};

let stopSystemThemeListener: (() => void) | undefined;

/** 全局只订阅一次；系统变化不修改用户偏好，沿用主题转场与配置通知。 */
export const installSystemThemeListener = (): (() => void) => {
  if (stopSystemThemeListener) return stopSystemThemeListener;
  const media = getThemeMedia();
  if (!media || typeof media.addEventListener !== "function") return () => {};
  const onChange = () => {
    if (getStoredThemePreference() !== "system") return;
    const domResolved = document.documentElement.dataset.resolvedTheme as ResolvedTheme | undefined;
    const resolvedTheme = resolveTheme("system");
    const changes = domResolved !== resolvedTheme;
    withThemeInk(() => { syncDocumentTheme(getStoredThemePreference()); }, changes);
    window.dispatchEvent(new Event("app-config-changed"));
  };
  media.addEventListener("change", onChange);
  const stop = () => {
    media.removeEventListener("change", onChange);
    if (stopSystemThemeListener === stop) stopSystemThemeListener = undefined;
  };
  stopSystemThemeListener = stop;
  return stop;
};

export const resolveAssetUrl = (assetUrl: string | null | undefined, backendPath = getRuntimeConfig().backendPath) => {
  const value = String(assetUrl || "").trim();
  if (!value || value.startsWith("t2-local-media:")) return "";
  if (value.startsWith("http://") || value.startsWith("https://")) {
    return value;
  }
  return `${backendPath}${value.startsWith("/") ? value : `/${value}`}`;
};

export const persistRuntimeConfig = (patch: Partial<RuntimeConfig>) => {
  if (!isClient()) return;
  const current = getRuntimeConfig();
  const next = { ...current, ...patch, backendPath: current.backendPath };
  const session = currentRoleSession(next.backendPath);
  if (session) roleSelection = { session, value: { roleId: next.roleId, roleName: next.roleName, companionName: next.companionName } };
  persistThemePreference(next.theme);
  syncDocumentTheme(next.theme);
  window.dispatchEvent(new Event("app-config-changed"));
};

if (isClient()) {
  try { for (const key of ["role_id", "role_name", "companion_name"]) localStorage.removeItem(key); } catch { /* Storage is optional for role selection. */ }
  installSystemThemeListener();
  void loadRuntimeConfig();
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => stopSystemThemeListener?.());
}
