export const NATIVE_DEEP_LINK_EVENT = "t2-native-deep-link";

const STATIC_ROUTES = new Set([
  "chat",
  "memory",
  "diary",
  "roles",
  "schedule",
  "workshop",
  "profile",
  "settings",
]);

type NativeDeepLinkBridge = {
  takePendingDeepLink: () => Promise<string | null>;
  takePendingNotification?: () => Promise<string | null>;
  setBackgroundMessagingEnabled?: (enabled: boolean) => Promise<boolean>;
  reportNativeSessionFailure?: (code: string) => Promise<void>;
  getBackgroundRunStatus?: () => Promise<string>;
  openBackgroundRunSettings?: () => Promise<boolean>;
  onlinePushInstallation?: () => Promise<string>;
  onlinePushBinding?: () => Promise<string | null>;
  onlinePushConfigured?: () => Promise<boolean>;
  onlinePushNotificationsAllowed?: () => Promise<boolean>;
  openOnlinePushNotificationSettings?: () => Promise<void>;
  openOnlineContactNotificationSettings?: () => Promise<void>;
  onlinePushReceipts?: () => Promise<string>;
  acknowledgeOnlinePushReceipt?: (event: string, stage: string, binding: string) => Promise<void>;
  startOnlinePush?: (binding: string, secret: string) => Promise<boolean>;
  stopOnlinePush?: () => Promise<void>;
};

declare global {
  interface Window {
    T2NativeBridge?: NativeDeepLinkBridge;
  }
}

export function parseT2DeepLink(rawValue: unknown): string | null {
  if (typeof rawValue !== "string") return null;
  // Android WebView can treat the authority of t2: as part of its path.
  // The native entry point emits a fixed route grammar, which we parse directly.
  const match = /^t2:\/\/([a-z]+)((?:\/[a-z0-9-]+)*)(?:\/)?$/i.exec(rawValue.trim());
  if (!match) return null;
  const host = match[1].toLowerCase();
  const segments = match[2].split("/").slice(1);
  if (STATIC_ROUTES.has(host) && segments.length === 0) return `/${host}`;
  if (host === "online" && segments.length === 2) {
    const [role, cursor] = segments;
    if (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(role)
      && /^[1-9]\d*$/.test(cursor) && Number.isSafeInteger(Number(cursor))) {
      return `/chat/online/${role.toLowerCase()}?message=${cursor}`;
    }
  }
  if (host === "roles" && segments.length === 2 && segments[1] === "edit" && /^[1-9]\d*$/.test(segments[0])) {
    const roleId = Number(segments[0]);
    return Number.isSafeInteger(roleId) ? `/roles/${roleId}/edit` : null;
  }
  return null;
}

export function installNativeDeepLinkBridge(onRoute: (route: string) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const bridge = window.T2NativeBridge;
  if (!bridge) return () => {};
  let active = true;
  const consume = () => {
    void bridge.takePendingDeepLink().then(raw => {
      const route = parseT2DeepLink(raw);
      if (active && route) onRoute(route);
    }).catch(() => {});
  };
  window.addEventListener(NATIVE_DEEP_LINK_EVENT, consume);
  queueMicrotask(() => { if (active) consume(); });
  return () => {
    active = false;
    window.removeEventListener(NATIVE_DEEP_LINK_EVENT, consume);
  };
}
