import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { parseNotificationTarget, type NotificationTarget } from "../realtime/notificationTarget";

export type NativeNotificationPermission = "granted" | "denied" | "prompt" | "unsupported" | "unavailable";
export type NativeNotificationDelivery = "sent" | "denied" | "permission_required" | "unsupported" | "failed" | "suppressed";

export const NATIVE_NOTIFICATION_PERMISSION_EVENT = "t2-native-notification-permission";

export function normalizeNativeNotificationPermission(value: unknown): NativeNotificationPermission {
  if (value === "granted" || value === "denied") return value;
  if (value === "prompt" || value === "prompt-with-rationale") return "prompt";
  return "unavailable";
}

export function normalizeNativeNotificationDelivery(value: unknown): NativeNotificationDelivery {
  if (value === "sent" || value === "denied" || value === "permission_required" || value === "suppressed") return value;
  return "failed";
}

function hasNativeRuntime(): boolean {
  return typeof window !== "undefined" && isTauri();
}

function publishPermission(permission: NativeNotificationPermission) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(NATIVE_NOTIFICATION_PERMISSION_EVENT, {
    detail: { permission },
  }));
}

export async function getNativeNotificationPermission(): Promise<NativeNotificationPermission> {
  if (!hasNativeRuntime()) return "unsupported";
  try {
    const permission = normalizeNativeNotificationPermission(
      await invoke<string>("notification_permission_state"),
    );
    publishPermission(permission);
    return permission;
  } catch {
    publishPermission("unavailable");
    return "unavailable";
  }
}

export async function requestNativeNotificationPermission(): Promise<NativeNotificationPermission> {
  if (!hasNativeRuntime()) return "unsupported";
  try {
    const permission = normalizeNativeNotificationPermission(
      await invoke<string>("request_notification_permission"),
    );
    publishPermission(permission);
    return permission;
  } catch {
    publishPermission("unavailable");
    return "unavailable";
  }
}

export async function sendNativeNotification(
  title: string,
  body: string,
  target: NotificationTarget,
  silent = false,
): Promise<NativeNotificationDelivery> {
  if (!hasNativeRuntime()) return "unsupported";
  try {
    const delivery = normalizeNativeNotificationDelivery(
      await invoke<string>("notify_humanized_reply", { title, body, target, silent }),
    );
    return delivery;
  } catch {
    return "failed";
  }
}

export type NativeNotificationPlatform = "macos" | "windows" | "android";

export async function nativeNotificationPlatform(): Promise<NativeNotificationPlatform | null> {
  if (!hasNativeRuntime()) return null;
  try {
    const platform = await invoke<string>("native_notification_platform");
    return platform === "macos" || platform === "windows" || platform === "android" ? platform : null;
  } catch { return null; }
}

export async function setNativeNotificationScope(scope: string): Promise<void> {
  if (hasNativeRuntime()) await invoke("set_notification_scope", { scope });
}

export async function installNotificationClick(onTarget: (target: NotificationTarget) => void): Promise<() => void> {
  if (!hasNativeRuntime()) return () => {};
  let active = true;
  const consume = async () => {
    const bridge = window.T2NativeBridge;
    const raw = bridge?.takePendingNotification
      ? await bridge.takePendingNotification()
      : await invoke<unknown>("take_notification_target");
    const target = parseNotificationTarget(raw);
    if (active && target) onTarget(target);
  };
  const handle = () => { void consume().catch(() => {}); };
  window.addEventListener("t2-notification-open", handle);
  // Android uses its existing document bridge, including cold-start pending clicks.
  let unlisten: () => void;
  try {
    unlisten = window.T2NativeBridge?.takePendingNotification
      ? () => {}
      : await listen("t2-notification-open", handle);
  } catch (error) {
    window.removeEventListener("t2-notification-open", handle);
    throw error;
  }
  handle();
  return () => { active = false; window.removeEventListener("t2-notification-open", handle); unlisten(); };
}
