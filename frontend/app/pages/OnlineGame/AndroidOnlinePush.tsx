import { createContext, useContext, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { T2Button } from "~/components/ui/t2-button";
import { request } from "~/lib/api/core";
import { getStoredAuthTokenSnapshot } from "~/lib/auth-tokens";

const setting = "t2-online-android-session";
type DeviceReceipt = { event_id: string; stage: string; binding: string; observed_at: number };

function useAndroidOnlinePush() {
  const bridge = typeof window === "undefined" ? undefined : window.T2NativeBridge;
  const [installation, setInstallation] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const pending = useRef<AbortController | null>(null);

  const synchronize = useCallback(async (mode: "enable" | "restore" | "disable", installationId: string) => {
    const expectedSessionId = getStoredAuthTokenSnapshot().sessionId;
    if (!bridge || !expectedSessionId || pending.current) return;
    if (mode === "restore" && localStorage.getItem(setting) !== expectedSessionId) return;
    const operation = new AbortController();
    pending.current = operation;
    const { signal } = operation;
    const url = `/push/installations/${installationId}/subscriptions/android`;
    const sessionIsCurrent = () => !signal.aborted && getStoredAuthTokenSnapshot().sessionId === expectedSessionId;
    setBusy(true);
    setNotice("");
    try {
      if (mode === "disable") {
        await bridge.stopOnlinePush?.();
        if (!sessionIsCurrent()) return;
        localStorage.removeItem(setting);
        setEnabled(false);
        await request(url, { method: "DELETE", expectedSessionId, signal }, true, false);
        return;
      }
      const permission = await bridge.onlinePushNotificationsAllowed?.();
      if (!sessionIsCurrent()) return;
      if (!permission) {
        await bridge.stopOnlinePush?.();
        if (!sessionIsCurrent()) return;
        setEnabled(false);
        setNotice("请在系统设置中允许 T² 发送通知。");
        if (mode === "enable") await bridge.openOnlinePushNotificationSettings?.();
        return;
      }
      if (mode === "restore") {
        const configured = await bridge.onlinePushConfigured?.();
        if (!sessionIsCurrent()) return;
        if (configured) {
          setEnabled(true);
          return;
        }
      }
      const existingBinding = mode === "restore" ? await bridge.onlinePushBinding?.() : null;
      if (!sessionIsCurrent()) return;
      const binding = existingBinding || crypto.randomUUID();
      const secret = Array.from(crypto.getRandomValues(new Uint8Array(32)),
        byte => byte.toString(16).padStart(2, "0")).join("");
      const result = await request<{ binding: string }>(url, {
        method: "PUT", body: { stream_secret: secret, binding }, expectedSessionId, signal,
      }, true, false);
      if (!sessionIsCurrent()) return;
      if (result.binding !== binding || !await bridge.startOnlinePush?.(binding, secret)) throw new Error("后台收信未启动");
      if (!sessionIsCurrent()) return;
      localStorage.setItem(setting, expectedSessionId);
      setEnabled(true);
    } catch {
      if (sessionIsCurrent()) setNotice(mode === "disable"
        ? "手机上的通知已关闭，服务端暂未确认。"
        : "暂时无法启用或更新系统通知，请检查网络后重试。");
    } finally {
      if (pending.current === operation) {
        pending.current = null;
        setBusy(false);
      }
    }
  }, [bridge]);

  useEffect(() => {
    if (!bridge?.onlinePushInstallation) return;
    const lifecycle = new AbortController();
    let flushing = false;
    const flushReceipts = async (id: string) => {
      const session = getStoredAuthTokenSnapshot().sessionId;
      if (flushing || !session || localStorage.getItem(setting) !== session) return;
      flushing = true;
      try {
        const receipts = Object.values(JSON.parse(await bridge.onlinePushReceipts?.() || "{}") as Record<string, DeviceReceipt>);
        for (const receipt of receipts) {
          if (lifecycle.signal.aborted || getStoredAuthTokenSnapshot().sessionId !== session) break;
          if (receipt.observed_at >= Date.now() / 1000 - 7 * 86400) {
            await request("/push/receipts", {
              method: "POST", expectedSessionId: session, body: { ...receipt, installation_id: id }, signal: lifecycle.signal,
            }, true, false);
          }
          if (lifecycle.signal.aborted || getStoredAuthTokenSnapshot().sessionId !== session) return;
          await bridge.acknowledgeOnlinePushReceipt?.(receipt.event_id, receipt.stage, receipt.binding);
        }
      } catch {
        // 下次恢复前台时重试。
      } finally { flushing = false; }
    };
    let refresh: (() => void) | undefined;
    void (async () => {
      const id = await bridge.onlinePushInstallation?.();
      if (!id || lifecycle.signal.aborted) return;
      setInstallation(id);
      refresh = () => { void synchronize("restore", id); void flushReceipts(id); };
      refresh();
      window.addEventListener("t2-native-resume", refresh);
    })().catch(() => {});

    return () => {
      if (refresh) window.removeEventListener("t2-native-resume", refresh);

      lifecycle.abort();
      pending.current?.abort();
      pending.current = null;
    };
  }, [bridge, synchronize]);

  return { installation, bridge, busy, enabled, notice, setNotice, synchronize };
}

const PushContext = createContext<ReturnType<typeof useAndroidOnlinePush> | null>(null);

export function AndroidOnlinePushProvider({ children }: { children: ReactNode }) {
  const controls = useAndroidOnlinePush();
  return <PushContext.Provider value={controls}>{children}</PushContext.Provider>;
}

export default function AndroidOnlinePush() {
  const controls = useContext(PushContext);
  if (!controls?.installation) return null;
  const { installation, bridge, busy, enabled, notice, setNotice, synchronize } = controls;
  return <section className="notification-device-card" aria-label="手机后台通知">
    <div className="notification-status-row">
      <div className="notification-status-meta">
        <span className="notification-dot" data-state={enabled ? "on" : "off"} aria-hidden="true" />
        <div>
          <strong>手机通知</strong>
          <span>{enabled ? "已开启后台收信" : "未开启"}</span>
        </div>
      </div>
      <T2Button type="button" size="sm" variant={enabled ? "outline" : "default"} disabled={busy}
        onClick={() => { void synchronize(enabled ? "disable" : "enable", installation); }}>
        {busy ? "更新中…" : enabled ? "关闭通知" : "开启通知"}
      </T2Button>
    </div>
    <div className="notification-quick-links">
      {bridge?.openOnlineContactNotificationSettings && (
        <T2Button type="button" variant="ghost" size="sm" onClick={() => {
          void bridge.openOnlineContactNotificationSettings?.().catch(() => setNotice("无法打开系统通知设置。"));
        }}>
          锁屏提醒设置
        </T2Button>
      )}
      <T2Button type="button" variant="ghost" size="sm" onClick={() => {
        void bridge?.openBackgroundRunSettings?.().then(opened => {
          if (!opened) setNotice("无法打开省电策略设置。");
        }).catch(() => setNotice("无法打开省电策略设置。"));
      }}>
        省电白名单
      </T2Button>
    </div>
    {notice && <p role="status" className="text-xs text-muted-foreground">{notice}</p>}
  </section>;
}
