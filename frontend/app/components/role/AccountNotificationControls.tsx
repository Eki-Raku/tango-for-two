import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { publicBrand } from "~/branding/publicBrand";
import { AndroidBackgroundRunRow } from "~/components/role/AndroidBackgroundRunRow";
import { WebPushPermissionRow } from "~/components/role/WebPushPermissionRow";
import { T2Button } from "~/components/ui/t2-button";
import { T2Checkbox } from "~/components/ui/t2-checkbox";
import { T2Toast } from "~/components/ui/t2-toast";
import { useAccess } from "~/features/access/AccessProvider";
import { useT2Notice } from "~/hooks/useT2Notice";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";
import { currentAccountScopeKey } from "~/lib/account-scope";
import { request, type PushPreviewLevel } from "~/lib/api/core";
import type { AccountNotificationSettings } from "~/lib/api/settings";
import { localGameReadsEnabled } from "~/lib/api/transport";
import { errorUserMessage } from "~/lib/api-error";
import { getStoredAuthTokens } from "~/lib/auth-tokens";
import {
  getNativeNotificationPermission,
  NATIVE_NOTIFICATION_PERMISSION_EVENT,
  requestNativeNotificationPermission,
  type NativeNotificationPermission,
} from "~/lib/nativeNotifications";
import { readWithinDeadline } from "~/lib/read-within-deadline";
import { getRuntimeConfig } from "~/lib/runtime-config";
import { publishNotificationPrivacy } from "~/realtime/notificationPrivacy";
import { useAuthStore } from "~/stores/authStore";

const PUSH_PREVIEW_OPTIONS: {
  value: AccountNotificationSettings["push_preview_level"];
  label: string;
  senderLine: string;
  bodyLine: string;
}[] = [
  { value: "off", label: "关闭通知", senderLine: "", bodyLine: "" },
  { value: "generic_message", label: "仅提醒到达", senderLine: publicBrand.desktop_product_name, bodyLine: "你有一条新消息" },
  { value: "role_only", label: "只显示是谁", senderLine: "角色名", bodyLine: "发来一条消息" },
  { value: "full_preview", label: "显示消息正文", senderLine: "角色名", bodyLine: "具体消息内容" },
];

const privacyReads = new Map<string, AbortController>();

async function refreshNotificationPrivacy(backendPath: string, accountId: string, accountScope: string) {
  const isCurrent = () =>
    currentAccountScopeKey(getRuntimeConfig().backendPath, useAuthStore.getState().user?.user_id) === accountScope;
  if (!isCurrent()) return;

  // Read after the save has committed. Earlier responses can arrive after a
  // different role has already saved a newer account setting.
  const expectedSessionId = getStoredAuthTokens(backendPath).sessionId;
  const ticket = { controller: new AbortController(), timedOut: false };
  privacyReads.get(accountScope)?.abort();
  privacyReads.set(accountScope, ticket.controller);
  let level: PushPreviewLevel = "off";
  try {
    const saved = await readWithinDeadline(ticket, () => request<AccountNotificationSettings>(localGameReadsEnabled() ? "/notifications/privacy" : "/system/settings", {
      backendPath, expectedSessionId, signal: ticket.controller.signal,
    }));
    level = saved.push_preview_level ?? "off";
  } catch {
    // While account privacy cannot be confirmed, native notifications stay off.
  }
  if (privacyReads.get(accountScope) !== ticket.controller) return;
  privacyReads.delete(accountScope);
  if (isCurrent()) publishNotificationPrivacy(backendPath, accountId, level);
}

type AccountNotificationControlsProps = {
  roleId?: number;
  backendPath?: string;
  enabled: boolean;
  settings: AccountNotificationSettings;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
};

export function AccountNotificationControls({
  roleId,
  backendPath,
  enabled,
  settings,
  onDirtyChange,
  onSaved,
}: AccountNotificationControlsProps) {
  const access = useAccess();
  const local = localGameReadsEnabled();
  const [preferences, setPreferences] = useState(settings);
  const [savedPreferences, setSavedPreferences] = useState(settings);
  const [saving, setSaving] = useState(false);
  const savePending = useRef(false);
  const captureOwner = useUiRequestOwner(0, backendPath);
  const { notice, showError, pushNotice, clearNotice } = useT2Notice();
  const [requestingNotificationPermission, setRequestingNotificationPermission] = useState(false);
  const [nativeNotificationPermission, setNativeNotificationPermission] = useState<NativeNotificationPermission>("unsupported");
  const canRead = access.can("settings.view");
  const locked = saving || !enabled || !access.can("settings.manage");
  const previewDirty = preferences.push_preview_level !== savedPreferences.push_preview_level;
  const desktopDirty = preferences.desktop_online_suppresses_mobile !== savedPreferences.desktop_online_suppresses_mobile;
  const dirty = previewDirty || desktopDirty;
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);

  const update = <Key extends keyof AccountNotificationSettings>(key: Key, value: AccountNotificationSettings[Key]) => {
    setPreferences(current => ({ ...current, [key]: value }));
    clearNotice();
  };

  async function save() {
    if (!dirty || !canRead || locked || savePending.current) return;
    const isCurrent = captureOwner();
    const accountId = useAuthStore.getState().user?.user_id;
    const accountScope = currentAccountScopeKey(backendPath, accountId);
    const patch: Partial<AccountNotificationSettings> = {
      ...(previewDirty ? { push_preview_level: preferences.push_preview_level } : {}),
      ...(desktopDirty ? { desktop_online_suppresses_mobile: preferences.desktop_online_suppresses_mobile } : {}),
    };
    savePending.current = true;
    setSaving(true);
    clearNotice();
    try {
      await request(local ? "/notifications/privacy" : "/system/settings", {
        method: local ? "PATCH" : "POST", backendPath, body: patch,
      });
      // A role switch discards UI feedback, but an account save still changes
      // notification privacy for the original session.
      if (backendPath && accountId && accountScope && patch.push_preview_level !== undefined) {
        void refreshNotificationPrivacy(backendPath, String(accountId), accountScope);
      }
      if (!isCurrent()) return;
      setSavedPreferences(preferences);
      onSaved();
    } catch (reason) {
      if (isCurrent()) showError(errorUserMessage(reason, "通知设置保存失败，请稍后重试"));
    } finally {
      savePending.current = false;
      if (isCurrent()) setSaving(false);
    }
  }

  useEffect(() => {
    if (!enabled || !canRead) return;
    let cancelled = false;
    const syncPermission = (event: Event) => {
      const permission = (event as CustomEvent<{ permission?: NativeNotificationPermission }>).detail?.permission;
      if (permission) setNativeNotificationPermission(permission);
    };
    window.addEventListener(NATIVE_NOTIFICATION_PERMISSION_EVENT, syncPermission);
    void getNativeNotificationPermission().then((permission) => {
      if (!cancelled) setNativeNotificationPermission(permission);
    });
    return () => {
      cancelled = true;
      window.removeEventListener(NATIVE_NOTIFICATION_PERMISSION_EVENT, syncPermission);
    };
  }, [enabled, canRead]);

  const requestNotificationPermission = async () => {
    if (requestingNotificationPermission) return;
    setRequestingNotificationPermission(true);
    const permission = await requestNativeNotificationPermission();
    setNativeNotificationPermission(permission);
    setRequestingNotificationPermission(false);
  };

  if (!canRead) return null;

  return (
    <>
      {!local && <div className="notification-device-card"><div className="notification-status-row">
        <span className="text-sm font-medium">电脑在线时，手机免打扰</span>
        <T2Checkbox
          variant="switch"
          checked={preferences.desktop_online_suppresses_mobile}
          onCheckedChange={(checked) => update("desktop_online_suppresses_mobile", checked)}
          disabled={locked}
          aria-label="电脑端在线时，手机端不提醒"
        />
      </div></div>}
      <fieldset className="notification-preview-fieldset" disabled={locked}>
        <legend className="notification-preview-legend">锁屏通知隐私</legend>
        <div className="notification-preview-grid">
          {PUSH_PREVIEW_OPTIONS.map(option => {
            const selected = preferences.push_preview_level === option.value;
            return <label key={option.value} className="notification-preview-card" data-selected={selected ? "true" : undefined} data-mode={option.value}>
              <input type="radio" className="sr-only" name={"push-preview-account"} checked={selected} onChange={() => update("push_preview_level", option.value)} aria-label={option.label} />
              <div className="notification-lockscreen-mock" aria-hidden="true">
                {option.value === "off" ? (
                  <div className="notification-mock-muted">锁屏静默</div>
                ) : (
                  <div className="notification-mock-banner">
                    <span className="notification-mock-badge" />
                    <div className="notification-mock-lines">
                      <strong>{option.senderLine}</strong>
                      <span>{option.bodyLine}</span>
                    </div>
                  </div>
                )}
              </div>
              <div className="notification-preview-foot">
                <span className="notification-preview-title">{option.label}</span>
                <span className="notification-preview-radio" aria-hidden="true" />
              </div>
            </label>;
          })}
        </div>
      </fieldset>
      {enabled && preferences.push_preview_level !== "off" && nativeNotificationPermission !== "unsupported" ? (
        <div className="notification-device-card mt-3">
          <div className="notification-status-row">
            <div className="notification-status-meta">
              <span className="notification-dot" data-state={nativeNotificationPermission === "granted" ? "on" : nativeNotificationPermission === "denied" ? "err" : "off"} aria-hidden="true" />
              <div role={nativeNotificationPermission === "denied" ? "alert" : undefined}>
                <strong>系统通知权限</strong>
                <span className={nativeNotificationPermission === "denied" ? "text-destructive" : undefined}>
                  {nativeNotificationPermission === "granted"
                    ? "已授权"
                    : nativeNotificationPermission === "denied"
                      ? `已拒绝（请在系统设置开启 ${publicBrand.desktop_product_name}）`
                      : nativeNotificationPermission === "unavailable"
                        ? "暂无法读取"
                        : "未授权"}
                </span>
              </div>
            </div>
            {nativeNotificationPermission !== "granted" ? (
              <T2Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  if (nativeNotificationPermission === "prompt") void requestNotificationPermission();
                  else void getNativeNotificationPermission().then(setNativeNotificationPermission);
                }}
                disabled={requestingNotificationPermission}
              >
                {requestingNotificationPermission ? <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" /> : null}
                {nativeNotificationPermission === "prompt" ? "授权通知" : "重试"}
              </T2Button>
            ) : null}
          </div>
          {nativeNotificationPermission === "granted"
            ? <AndroidBackgroundRunRow onNotice={pushNotice} /> : null}
        </div>
      ) : null}
      {enabled && preferences.push_preview_level !== "off" && nativeNotificationPermission === "unsupported"
        ? <WebPushPermissionRow backendPath={backendPath} onNotice={pushNotice} /> : null}
      <div className="account-notification-save mt-3 flex items-center justify-between gap-3">
        <span className="t2-save-state" data-dirty={dirty} role="status">{saving ? "正在保存…" : dirty ? "有未保存的修改" : "已保存"}</span>
        <T2Button type="button" variant="secondary" size="sm" onClick={() => void save()} disabled={locked || !dirty}>
          {saving ? "保存中…" : "保存通知设置"}
        </T2Button>
      </div>
      <T2Toast message={enabled ? notice.message : ""} tone={notice.tone} durationMs={0} onDismiss={clearNotice} />
    </>
  );
}
