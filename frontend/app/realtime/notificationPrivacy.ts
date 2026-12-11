import type { PushPreviewLevel } from "~/lib/api";

type NotificationPrivacyListener = (level: PushPreviewLevel) => void;

export type NotificationPrivacyRequestFence = {
  apply(level: PushPreviewLevel, listener: NotificationPrivacyListener): boolean;
};

export const NATIVE_NOTIFICATION_PREVIEW_MAX_CHARS = 80;

export function truncateNotificationPreview(value: string): string {
  return Array.from(String(value || "")).slice(0, NATIVE_NOTIFICATION_PREVIEW_MAX_CHARS).join("");
}

export function notificationPreview(level: PushPreviewLevel, brand: string, roleName: string, content: string) {
  if (level === "generic_message") return { title: brand, body: "你有一条新消息" };
  if (level === "role_only") return { title: roleName, body: "发来一条消息" };
  if (level === "full_preview") return { title: roleName, body: truncateNotificationPreview(content || "你有一条新消息") };
  return null;
}

const listeners = new Map<string, Set<NotificationPrivacyListener>>();
const revisions = new Map<string, number>();

export function notificationPrivacyKey(backendPath: string, accountId: string): string {
  return JSON.stringify([String(backendPath || "").trim(), String(accountId || "").trim()]);
}

export function subscribeNotificationPrivacy(
  backendPath: string,
  accountId: string,
  listener: NotificationPrivacyListener,
): () => void {
  const key = notificationPrivacyKey(backendPath, accountId);
  const scopedListeners = listeners.get(key) ?? new Set<NotificationPrivacyListener>();
  scopedListeners.add(listener);
  listeners.set(key, scopedListeners);
  return () => {
    scopedListeners.delete(listener);
    if (scopedListeners.size === 0) listeners.delete(key);
  };
}

/**
 * Capture the published revision before starting an account-scoped fetch.
 * A response from that fetch may apply only while no newer save has been
 * published for the same backend/account scope.
 */
export function createNotificationPrivacyRequestFence(
  backendPath: string,
  accountId: string,
): NotificationPrivacyRequestFence {
  const key = notificationPrivacyKey(backendPath, accountId);
  const revision = revisions.get(key) ?? 0;
  return {
    apply(level, listener) {
      if ((revisions.get(key) ?? 0) !== revision) return false;
      listener(level);
      return true;
    },
  };
}

export function publishNotificationPrivacy(
  backendPath: string,
  accountId: string,
  level: PushPreviewLevel,
): void {
  const key = notificationPrivacyKey(backendPath, accountId);
  revisions.set(key, (revisions.get(key) ?? 0) + 1);
  for (const listener of listeners.get(key) ?? []) listener(level);
}
