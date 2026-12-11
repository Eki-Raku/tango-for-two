import { useEffect, useState } from "react";
import { AccountProactiveControls } from "~/components/role/AccountProactiveControls";
import { AccountNotificationControls } from "~/components/role/AccountNotificationControls";
import { useSettingsPending, useSettingsVisible } from "./useSettingsApi";
import type { AccountNotificationSettings } from "~/lib/api/settings";
import { request } from "~/lib/api/core";
import { localGameReadsEnabled } from "~/lib/api/transport";
import { errorUserMessage } from "~/lib/api-error";
import AndroidOnlinePush from "~/pages/OnlineGame/AndroidOnlinePush";
import { T2Button } from "~/components/ui/t2-button";

export function NotificationSettingsSection({ backendPath, enabled, onSaved }: { backendPath?: string; enabled: boolean; onSaved: () => void }) {
  const [settings, setSettings] = useState<AccountNotificationSettings | null>(null);
  const [contactDirty, setContactDirty] = useState(false), [notificationDirty, setNotificationDirty] = useState(false);
  const active = useSettingsVisible() && enabled;
  const local = localGameReadsEnabled();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!local || !active) return;
    const controller = new AbortController();
    setError("");
    void request<Pick<AccountNotificationSettings, "push_preview_level">>("/notifications/privacy", {
      backendPath, signal: controller.signal,
    }).then(({ push_preview_level }) => {
      if (!controller.signal.aborted) setSettings({ push_preview_level, desktop_online_suppresses_mobile: false });
    }).catch(reason => {
      if (!controller.signal.aborted) setError(errorUserMessage(reason));
    });
    return () => controller.abort();
  }, [active, attempt, backendPath, local]);
  useSettingsPending(contactDirty);
  useSettingsPending(notificationDirty);
  return <div className="notification-settings space-y-5">
    <AndroidOnlinePush />
    {!local && <AccountProactiveControls backendPath={backendPath} enabled={active} onRead={setSettings} onDirtyChange={setContactDirty} onSaved={onSaved} />}
    {local && error && <div role="alert" className="notification-status-row"><p>{error}</p><T2Button size="sm" onClick={() => setAttempt(value => value + 1)}>重试</T2Button></div>}
    {settings && <AccountNotificationControls backendPath={backendPath} enabled={active} settings={settings} onDirtyChange={setNotificationDirty} onSaved={onSaved} />}
  </div>;
}
