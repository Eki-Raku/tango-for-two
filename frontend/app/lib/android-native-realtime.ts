import { Channel, invoke } from "@tauri-apps/api/core";
import type { AuthenticatedSseConnection, AuthenticatedSseOptions } from "./authenticated-sse";
import { clearAuthSessionIfRequestTokensCurrent } from "./auth-session";
import { getStoredAuthTokenSnapshot } from "./auth-tokens";
import { adoptAndroidCredentials, currentAndroidSession, synchronizeAndroidSession, type AndroidSessionView } from "./android-native-session";
import { subscribeVisibleResume } from "./visible-resume";

let policyRevision = 0;

type NativeMessage = {
  kind: "open" | "event" | "credentials" | "reconnecting" | "expired" | "closed";
  generation: number;
  reason?: string;
  credentials?: AndroidSessionView;
  event?: { event: string; id?: string; data: string };
};

/** Android只订阅原生流；后台消息不排队到页面，恢复前台由既有历史补齐。 */
export function connectAndroidRealtime(options: AuthenticatedSseOptions): AuthenticatedSseConnection {
  let closed = false;
  let connectionId: number | undefined;
  let attempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = 1000;
  const expected = getStoredAuthTokenSnapshot();
  let finish!: () => void;
  const done = new Promise<void>((resolve) => { finish = resolve; });
  const current = () => {
    const tokens = getStoredAuthTokenSnapshot();
    return !closed && tokens.backendScope === expected.backendScope && tokens.sessionId === expected.sessionId;
  };
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(retryTimer);
    unsubscribeResume?.();
    window.removeEventListener("online", resume);
    if (connectionId !== undefined) void invoke("android_realtime_stop", { connectionId }).catch(() => {});
    finish();
  };
  const retry = () => {
    if (!current()) { close(); return; }
    attempt++;
    options.onReconnecting?.();
    if (closed) return;
    retryTimer = setTimeout(() => { retryTimer = undefined; void start(); }, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 30_000);
  };
  const start = async () => {
    if (!current()) { close(); return; }
    const run = ++attempt;
    try {
      const { generation } = await synchronizeAndroidSession(expected);
      if (!current()) { close(); return; }
      const channel = new Channel<NativeMessage>();
      channel.onmessage = (message) => {
        if (!current() || run !== attempt || message.generation !== generation) return;
        if (message.kind === "credentials" && message.credentials) {
          void adoptAndroidCredentials(message.credentials, getStoredAuthTokenSnapshot()).catch(() => {});
        } else if (message.kind === "open") {
          retryDelay = 1000;
          options.onOpen?.();
        } else if (message.kind === "event" && message.event) options.onEvent(message.event);
        else if (message.kind === "reconnecting") options.onReconnecting?.();
        else if (message.kind === "expired") {
          attempt++;
          void clearAuthSessionIfRequestTokensCurrent(
            getStoredAuthTokenSnapshot(), "native-stream-session-rejected", options.backendPath,
          ).catch(() => {}).finally(close);
        } else if (message.kind === "closed") {
          if (message.reason === "forbidden") { options.onReconnecting?.(); close(); }
          else retry();
        }
      };
      const started = await invoke<number>("android_realtime_start", { generation, channel });
      if (!current()) {
        await invoke("android_realtime_stop", { connectionId: started });
        close();
      } else if (attempt <= run + 1) {
        connectionId = started;
      }
    } catch {
      if (!current()) close();
      else if (run === attempt) retry();
    }
  };
  const resume = () => {
    retryDelay = 1000;
    if (retryTimer === undefined) return;
    clearTimeout(retryTimer);
    retryTimer = undefined;
    void start();
  };
  const unsubscribeResume = typeof document === "undefined" ? undefined : subscribeVisibleResume(resume);
  window.addEventListener("online", resume);
  void start();
  return { close, done };
}

/** 当前账号策略直接送入原生；失败由原生默认关闭，禁止回退到页面通知。 */
export async function updateAndroidRealtimePolicy(policy: {
  allowed: boolean; previewLevel: string; brand: string; roleNames: Record<number, string>;
}): Promise<void> {
  const revision = ++policyRevision;
  const expected = getStoredAuthTokenSnapshot();
  if (!expected.sessionId) return;
  const session = currentAndroidSession() || await synchronizeAndroidSession(expected);
  if (revision !== policyRevision) return;
  await invoke("android_realtime_policy", { generation: session.generation, policy });
  if (revision === policyRevision) {
    await window.T2NativeBridge?.setBackgroundMessagingEnabled?.(policy.allowed && policy.previewLevel !== "off");
  }
}
