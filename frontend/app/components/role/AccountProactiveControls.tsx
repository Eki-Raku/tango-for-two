import { useEffect, useRef, useState } from "react";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";
import { T2Toast } from "~/components/ui/t2-toast";
import { useAccess } from "~/features/access/AccessProvider";
import { T2Button } from "~/components/ui/t2-button";
import { T2Checkbox } from "~/components/ui/t2-checkbox";
import { T2Input } from "~/components/ui/t2-input";
import { request } from "~/lib/api/core";
import { errorUserMessage } from "~/lib/api-error";
import { readWithinDeadline } from "~/lib/read-within-deadline";
import type { AccountNotificationSettings, SystemSettings } from "~/lib/api/settings";

type Controls = { proactive_enabled: boolean; daily_event_limit: number };
export function AccountProactiveControls({ roleId, backendPath, enabled, onSaved, onLimitChange, onDirtyChange, onRead }: {
  enabled: boolean;
  onRead: (settings: AccountNotificationSettings) => void;
  roleId?: number; backendPath?: string; onSaved?: () => void; onLimitChange?: (limit: number) => void; onDirtyChange: (dirty: boolean) => void;
}) {
  const access = useAccess();
  const [value, setValue] = useState<Controls | null>(null);
  const [saved, setSaved] = useState<Controls | null>(null);
  const [error, setError] = useState("");
  const [dismissedError, setDismissedError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const saving = useRef(false);
  const canRead = enabled && access.can("settings.view");
  const canSave = access.can("settings.manage");
  const captureOwner = useUiRequestOwner(0, backendPath);
  const dirty = !!value && JSON.stringify(value) !== JSON.stringify(saved);
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!canRead || saved) return;
    const isCurrent = captureOwner();
    const ticket = { controller: new AbortController(), timedOut: false };
    setError(""); setDismissedError("");
    void readWithinDeadline(ticket, () => request<SystemSettings>("/system/settings", { backendPath, signal: ticket.controller.signal }))
      .then(result => {
        if (ticket.controller.signal.aborted || !isCurrent()) return;
        const selected = { proactive_enabled: result.proactive_enabled, daily_event_limit: result.daily_event_limit };
        setValue(selected);
        setSaved(selected);
        onLimitChange?.(selected.daily_event_limit);
        onRead({
          push_preview_level: result.push_preview_level,
          desktop_online_suppresses_mobile: result.desktop_online_suppresses_mobile ?? false,
        });
      })
      .catch(reason => { if ((!ticket.controller.signal.aborted || ticket.timedOut) && isCurrent()) setError(errorUserMessage(reason)); });
    return () => ticket.controller.abort();
  }, [backendPath, reload, canRead, captureOwner, onLimitChange, onRead, saved]);
  if (!access.can("settings.view")) return <p className="text-xs text-muted-foreground">所有角色的账号设置需要设置查看权限。</p>;
  async function save() {
    if (!enabled || !value || !dirty || !canSave || saving.current) return;
    saving.current = true;
    setBusy(true); setError(""); setDismissedError("");
    const isCurrent = captureOwner();
    try {
      await request("/system/settings", { method: "POST", backendPath, body: {
        ...(value.proactive_enabled !== saved?.proactive_enabled ? { proactive_enabled: value.proactive_enabled } : {}),
        ...(value.daily_event_limit !== saved?.daily_event_limit ? { daily_event_limit: value.daily_event_limit } : {}),
      } });
      if (!isCurrent()) return;
      setSaved(value); onLimitChange?.(value.daily_event_limit); onSaved?.();
    } catch (reason) { if (isCurrent()) setError(errorUserMessage(reason)); }
    finally {
      saving.current = false;
      if (isCurrent()) setBusy(false);
    }
  }
  const retryRead = !value && !!error;
  const locked = !enabled || busy || !value || !canSave;
  return <section className="notification-device-card" aria-label="所有角色的主动联系">
    <fieldset disabled={locked} className="notification-status-row">
      <p className="text-sm font-medium">允许角色主动联系</p>
      <T2Checkbox variant="switch" aria-label="所有角色允许主动联系" checked={value?.proactive_enabled ?? false} onCheckedChange={checked => setValue(current => current && { ...current, proactive_enabled: checked })} />
    </fieldset>
    <div className="notification-status-row border-t border-[var(--t2-line)] pt-2.5">
      <fieldset disabled={locked} className="flex min-w-0 items-center gap-2 text-sm"><span>每日上限</span><T2Input className="w-16" aria-label="所有角色每日最多联系次数" type="number" min={0} max={20} step={1} value={value?.daily_event_limit ?? ""} onChange={event => { const limit = Number(event.target.value); if (Number.isInteger(limit) && limit >= 0 && limit <= 20) setValue(current => current && { ...current, daily_event_limit: limit }); }} /><span>次</span></fieldset>
      <T2Button size="sm" variant="secondary" onClick={() => retryRead ? setReload(current => current + 1) : void save()} disabled={!enabled || busy || (!retryRead && (!dirty || !canSave))}>{busy ? "保存中…" : retryRead ? "重试" : "保存"}</T2Button>
    </div>
    {(!canSave || (!value && !error)) && <p className="text-xs text-muted-foreground">{!canSave ? "只读权限" : "读取中…"}</p>}
    <T2Toast message={enabled && error !== dismissedError ? error : ""} tone="error" durationMs={0} onDismiss={() => setDismissedError(error)} />
  </section>;
}
