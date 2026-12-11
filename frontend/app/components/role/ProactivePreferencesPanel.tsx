import { useEffect, useRef, useState, type ReactNode } from "react";
import { useAccess } from "~/features/access/AccessProvider";
import { SceneLink as Link, SceneReady } from "~/components/transition/SceneCut";
import { T2Toast } from "~/components/ui/t2-toast";
import { T2Button } from "~/components/ui/t2-button";
import { T2Checkbox } from "~/components/ui/t2-checkbox";
import { T2Input } from "~/components/ui/t2-input";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";
import { errorUserMessage, isApiError } from "~/lib/api-error";
import { proactiveApi, type RoleProactivePreferences } from "~/lib/api/proactive";
import { request } from "~/lib/api/core";
import { readWithinDeadline } from "~/lib/read-within-deadline";
import type { SystemSettings } from "~/lib/api/settings";

function roleFields(result: RoleProactivePreferences): RoleProactivePreferences {
  const { role_id, enabled, frequency, quiet_hours_enabled, quiet_hours_start, quiet_hours_end, relationship, profile_revision } = result;
  return {
    role_id,
    enabled,
    frequency,
    quiet_hours_enabled,
    quiet_hours_start,
    quiet_hours_end,
    ...(relationship ? { relationship } : {}),
    ...(profile_revision !== undefined ? { profile_revision } : {}),
  };
}
type Props = { roleId: number; roleName: string; backendPath?: string; enabled: boolean; onSaved?: (message: string) => void; sharingEnabled?: boolean; onOpenSharing?: () => void; onDirtyChange?: (dirty: boolean) => void; onBusyChange?: (busy: boolean) => void; children?: ReactNode; readOnly?: boolean; shared?: boolean };
export function ProactivePreferencesPanel({ roleId, roleName, backendPath, enabled, onSaved, sharingEnabled, onOpenSharing, onDirtyChange, onBusyChange, children, readOnly = false, shared = false }: Props) {
  const access = useAccess();
  const captureOwner = useUiRequestOwner(roleId, backendPath, enabled);
  const [preferences, setPreferences] = useState<RoleProactivePreferences | null>(null);
  const draftRef = useRef(preferences);
  draftRef.current = preferences;
  const [savedPreferences, setSavedPreferences] = useState<RoleProactivePreferences | null>(null);
  const [accountLimit, setAccountLimit] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(true);
  const preserveDraft = useRef(false);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [stale, setStale] = useState(false);
  const [reload, setReload] = useState(0);
  const savePending = useRef(false);
  const locked = !enabled || readOnly || !access.can("capabilities.manage");
  const dirty = !!preferences && JSON.stringify(preferences) !== JSON.stringify(savedPreferences);
  useEffect(() => { onBusyChange?.(saving || reading); return () => onBusyChange?.(false); }, [saving, reading, onBusyChange]);
  useEffect(() => { onDirtyChange?.(dirty || saving); }, [dirty, saving, onDirtyChange]);
  useEffect(() => {
    if (!enabled || roleId <= 0) return;
    const isCurrent = captureOwner();
    const ticket = { controller: new AbortController(), timedOut: false };
    setError(""); setReading(true);
    void readWithinDeadline(ticket, () => request<RoleProactivePreferences>(`/proactive/preferences?role_id=${roleId}`, { backendPath, signal: ticket.controller.signal }))
      .then(result => {
        if (ticket.controller.signal.aborted || !isCurrent()) return;
        const next = roleFields(result), draft = draftRef.current;
        if (preserveDraft.current && draft) {
          const sameLineage = draft.relationship?.lineage_id === next.relationship?.lineage_id;
          const requestedIntimacy = !!draft.relationship?.allow_intimate_relationship;
          setPreferences({ ...draft, relationship: next.relationship ? { ...next.relationship,
            allow_intimate_relationship: next.relationship.allow_intimate_relationship || (sameLineage && requestedIntimacy) } : undefined });
          if (!sameLineage && requestedIntimacy) setError("联系草稿已保留。关系记录已切换，亲密关系选择已重置，请检查后重新选择。");
        } else setPreferences(next);
        setSavedPreferences(next); setStale(false);
      })
      .catch(reason => { if ((!ticket.controller.signal.aborted || ticket.timedOut) && isCurrent()) setError(errorUserMessage(reason)); })
      .finally(() => { if (isCurrent()) { setReading(false); preserveDraft.current = false; } });
    return () => ticket.controller.abort();
  }, [enabled, roleId, backendPath, captureOwner, reload]);
  const canReadAccount = access.can("settings.view");
  useEffect(() => {
    if (!enabled || !canReadAccount || shared) return;
    const isCurrent = captureOwner();
    const ticket = { controller: new AbortController(), timedOut: false };
    void readWithinDeadline(ticket, () => request<SystemSettings>("/system/settings", { backendPath, signal: ticket.controller.signal }))
      .then(value => { if (!ticket.controller.signal.aborted && isCurrent()) setAccountLimit(value.daily_event_limit); }).catch(() => {});
    return () => ticket.controller.abort();
  }, [enabled, backendPath, captureOwner, canReadAccount, shared]);
  const update = <K extends keyof RoleProactivePreferences>(key: K, value: RoleProactivePreferences[K]) => { setPreferences(current => current && { ...current, [key]: value }); setError(""); };
  const enablesIntimacy = !!preferences?.relationship?.allow_intimate_relationship && !savedPreferences?.relationship?.allow_intimate_relationship;
  async function save(confirmed = false) {
    if (!preferences || !dirty || locked || savePending.current || stale || reading) return;
    if (enablesIntimacy && !confirmed) { setConfirm(true); return; }
    const relationship = savedPreferences?.relationship;
    if (enablesIntimacy && !relationship) return;
    savePending.current = true; setSaving(true); setError("");
    const isCurrent = captureOwner();
    const { relationship: _snapshot, profile_revision, ...fields } = preferences;
    try {
      const result = await proactiveApi.updatePreferences({
        ...fields,
        ...(profile_revision !== undefined ? { expected_profile_revision: profile_revision } : {}),
        ...(enablesIntimacy ? { allow_intimate_relationship: true as const, expected_lineage_id: relationship!.lineage_id, expected_boundary_version: relationship!.boundary_version } : {}),
      }, backendPath);
      if (!isCurrent()) return;
      const saved = roleFields(result); setPreferences(saved); setSavedPreferences(saved); setConfirm(false);
      onSaved?.(`${roleName || "TA"} 的相处偏好已保存`);
    } catch (reason) {
      if (!isCurrent()) return;
      if (isApiError(reason) && reason.errorCode === "COMMON-9006") { setStale(true); setConfirm(false); setError("关系边界已变化。草稿已保留，请重新读取后检查设置，再确认保存。"); }
      else setError(errorUserMessage(reason, "相处偏好保存失败，请重试"));
    } finally { savePending.current = false; if (isCurrent()) setSaving(false); }
  }
  return <section className="role-preference-editor" aria-label="相处偏好">
    <SceneReady state={preferences ? "ready" : error ? "error" : "pending"} />
    <div className="role-preference-scroll soft-scrollbar">
      {preferences && onOpenSharing && <T2Button type="button" variant="ghost" size="sm" onClick={onOpenSharing}>前往分享近况</T2Button>}
      {!preferences ? <div role="status">{error || "正在读取设置…"}{error && <T2Button onClick={() => setReload(v => v + 1)}>重新读取</T2Button>}</div> : <>
      <fieldset disabled={locked || saving || reading} className="preference-form">
        <div className="preference-contact"><h2>联系节奏</h2>
          <div className="preference-row"><div><strong>允许主动联系</strong>
            {sharingEnabled === false && <p>分享近况已关闭</p>}
            {sharingEnabled === true && <p>分享近况已开启</p>}</div><T2Checkbox variant="switch" checked={preferences.enabled} onCheckedChange={value => update("enabled", value)} aria-label="允许主动联系" /></div>
          <fieldset className="preference-choice-group" disabled={!preferences.enabled}><legend>联系频率</legend><div className="preference-frequency-cards">{([["standard", "自然"], ["balanced", "适中"], ["low", "少一些"]] as const).map(([value, label]) => <label className="t2-selection-radio" data-selected={preferences.frequency === value} key={value}>
            <input type="radio" name={`proactive-frequency-${roleId}`} checked={preferences.frequency === value} onChange={() => update("frequency", value)} /><span><strong>{label}</strong><small>{shared && value === "standard" ? "有合适时机时联系" : accountLimit == null && value === "standard" ? "按账号联系上限" : `最多 ${Math.min(accountLimit ?? 20, value === "standard" ? 20 : value === "balanced" ? 2 : 1)} 次 / 日`}</small></span>
          </label>)}</div></fieldset>
        </div>
        <div className="preference-privacy"><h2>时间与边界</h2>
          <div className="preference-row"><div><strong>免打扰时段</strong><p>在这段时间内不主动联系。</p></div><T2Checkbox variant="switch" checked={preferences.quiet_hours_enabled} disabled={!preferences.enabled} onCheckedChange={value => update("quiet_hours_enabled", value)} aria-label="启用免打扰时段" /></div>
          <div className="preference-times"><label>开始时间<T2Input type="time" value={preferences.quiet_hours_start} onChange={event => update("quiet_hours_start", event.target.value)} disabled={!preferences.enabled || !preferences.quiet_hours_enabled} aria-label="免打扰开始时间" /></label><label>结束时间<T2Input type="time" value={preferences.quiet_hours_end} onChange={event => update("quiet_hours_end", event.target.value)} disabled={!preferences.enabled || !preferences.quiet_hours_enabled} aria-label="免打扰结束时间" /></label></div>
          <div className="preference-row"><div><strong>允许形成亲密关系</strong><p>{!preferences.relationship ? "关系边界暂不可用，请重新读取。" : savedPreferences?.relationship?.allow_intimate_relationship ? "已允许形成亲密关系（开启后不可关闭）。" : "暂未开启；开启后关系可随相处发展，且无法再关闭。"}</p></div><T2Checkbox variant="switch" aria-label="是否允许形成亲密关系" checked={preferences.relationship?.allow_intimate_relationship ?? false} disabled={!preferences.relationship || savedPreferences?.relationship?.allow_intimate_relationship} onCheckedChange={value => update("relationship", { ...preferences.relationship!, allow_intimate_relationship: value })} /></div>
          {children}
        </div>
      </fieldset>
      {access.can("settings.view") && <div className="preference-account-link"><Link to="/settings?tab=notifications">账号联系与通知设置 →</Link></div>}
      </>}
    </div>
    <footer className="preference-save"><span role="status">{stale ? "关系边界已变化，草稿已保留。请重新读取并检查。" : saving ? "保存中…" : dirty ? "有未保存的修改" : "无未保存修改"}</span><div className="flex gap-2">
      {stale && <T2Button variant="ghost" disabled={reading} onClick={() => { preserveDraft.current = true; setReload(v => v + 1); }}>重新读取并检查</T2Button>}
      <T2Button variant="ghost" disabled={!dirty || saving || reading} onClick={() => { setPreferences(savedPreferences); setError(""); }}>还原</T2Button>
      <T2Button disabled={locked || saving || reading || !dirty || stale} onClick={() => void save()}>保存相处偏好</T2Button>
    </div></footer>
    <T2Toast placement="top" message={stale ? "" : error} tone="error" durationMs={0} onDismiss={() => setError("")} />
    <ThemedDialog open={confirm} busy={saving} title="允许形成亲密关系？" description="允许后关系可随日常相处发展，且一旦开启将不可关闭。" confirmLabel={saving ? "保存中…" : "确认并保存"} cancelLabel="继续编辑" onClose={() => { if (!saving) setConfirm(false); }} onConfirm={() => void save(true)} />
  </section>;
}
