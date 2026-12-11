import { isDesktopRuntime } from "~/lib/runtime-config";
import { getStoredAuthTokens } from "~/lib/auth-tokens";
import { pushApi, type WebPushSubscriptionPayload } from "~/lib/api/push";
import { sameKey, urlBase64ToUint8Array } from "~/lib/webPushCore";

export { PUSH_ROLE_QUERY, parsePushRole, stripPushRole, urlBase64ToUint8Array } from "~/lib/webPushCore";

export type WebPushPermission = "granted" | "denied" | "prompt" | "unsupported";

const SERVICE_WORKER_URL = "/t2-push-sw.js";

/** 浏览器支持 Service Worker、Push 与通知时才提供网页推送。 */
export function isWebPushSupported(): boolean {
  return !isDesktopRuntime() && typeof window !== "undefined" && window.isSecureContext
    && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

export function getWebPushPermission(): WebPushPermission {
  if (!isWebPushSupported()) return "unsupported";
  return Notification.permission === "default" ? "prompt" : Notification.permission;
}

function toPayload(subscription: PushSubscription): WebPushSubscriptionPayload | null {
  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return null;
  return { endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
    expirationTime: json.expirationTime ?? null };
}

const BINDING_CACHE = "t2-push-binding";
const BINDING_URL = "/t2-push-binding";
const OWNER_KEY = "t2:web-push-owner";
let operations: Promise<unknown> = Promise.resolve();

function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const pending = operations.catch(() => {}).then(operation);
  operations = pending;
  return pending;
}

export function disconnectWebPush(backendPath?: string): Promise<void> {
  const sessionId = getStoredAuthTokens(backendPath).sessionId;
  return serialize(async () => {
    if (!isWebPushSupported() || getStoredAuthTokens(backendPath).sessionId !== sessionId) return;
    const registration = await navigator.serviceWorker.getRegistration("/");
    if (!registration?.active?.scriptURL.endsWith(SERVICE_WORKER_URL)) return;
    localStorage.removeItem(OWNER_KEY);
    await caches.delete(BINDING_CACHE);
    for (const notification of await registration.getNotifications()) notification.close();
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) await subscription.unsubscribe();
    if (sessionId) void pushApi.deleteSubscription(backendPath, sessionId).catch(() => {});
  });
}

/**
 * 确保当前登录会话已登记订阅。只在权限已授予时调用；服务端未开启推送时直接返回。
 * 公钥变化（服务器重新生成 VAPID）时先退订旧订阅再重订。
 */
export function syncWebPushSubscription(backendPath?: string): Promise<boolean> {
  const sessionId = getStoredAuthTokens(backendPath).sessionId;
  return serialize(() => syncSubscription(backendPath, sessionId));
}

async function syncSubscription(backendPath: string | undefined, sessionId: string): Promise<boolean> {
  const current = () => Boolean(sessionId) && getStoredAuthTokens(backendPath).sessionId === sessionId;
  if (!current()) return false;
  if (getWebPushPermission() !== "granted") return false;
  const owner = JSON.stringify([backendPath, sessionId]);
  if (localStorage.getItem(OWNER_KEY) !== owner) await caches.delete(BINDING_CACHE);
  const config = await pushApi.config(backendPath);
  if (!current() || !config.enabled || !config.public_key) return false;
  const registration = await navigator.serviceWorker.register(SERVICE_WORKER_URL);
  await navigator.serviceWorker.ready;
  const applicationServerKey = urlBase64ToUint8Array(config.public_key);
  let subscription = await registration.pushManager.getSubscription();
  const currentKey = subscription?.options.applicationServerKey;
  if (!current()) return false;
  if (subscription && (localStorage.getItem(OWNER_KEY) !== owner ||
      (currentKey && !sameKey(new Uint8Array(currentKey), applicationServerKey)))) {
    await caches.delete(BINDING_CACHE);
    await subscription.unsubscribe();
    for (const notification of await registration.getNotifications()) notification.close();
    subscription = null;
  }
  subscription ??= await registration.pushManager.subscribe({
    userVisibleOnly: true, applicationServerKey: applicationServerKey as BufferSource,
  });
  const payload = toPayload(subscription);
  if (!payload) return false;
  if (!current()) {
    await subscription.unsubscribe();
    return false;
  }
  await pushApi.saveSubscription(payload, backendPath, sessionId);
  if (!current()) {
    await subscription.unsubscribe();
    return false;
  }
  await (await caches.open(BINDING_CACHE)).put(BINDING_URL, new Response(sessionId));
  localStorage.setItem(OWNER_KEY, owner);
  return true;
}

/** 请求通知权限，授予后立即登记订阅。 */
export async function enableWebPush(backendPath?: string): Promise<WebPushPermission> {
  if (!isWebPushSupported()) return "unsupported";
  const result = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  const permission = result === "default" ? "prompt" : result;
  if (permission === "granted" && !await syncWebPushSubscription(backendPath)) {
    throw new Error("web_push_subscription_unavailable");
  }
  return permission;
}
