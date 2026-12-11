import { subscribeVisibleResume } from "~/lib/visible-resume";
import { percentRange, type Estimate, type EstimateReadStatus } from "~/pages/Capabilities/CapabilityCostPreview";
import { SceneReady } from "~/components/transition/SceneCut";
import { T2Toast } from "~/components/ui/t2-toast";
import { useT2Notice } from "~/hooks/useT2Notice";
import { T2ContextPanel } from "~/components/ui/t2-context-panel";
import { useCallback, useEffect, useRef, useState } from "react";
import { request } from "~/lib/api/core";
import { errorUserMessage } from "~/lib/api-error";
import { T2StatusCard } from "~/components/ui/t2-status-card";
import { T2Button } from "~/components/ui/t2-button";
import { Check } from "lucide-react";
import { lifeEligibilityHint } from "./lifeEligibility";
import { businessNow } from "~/lib/business-clock";
import { readWithinDeadline, type BoundedRead } from "~/lib/read-within-deadline";

type Intensity = "basic" | "standard" | "rich";
type Status = { intensity: Intensity; lineage_id: string; used: number; limit: number;
  local_date: string; reason: string; next_eligible_at: number | null; timezone_name?: string;
  last_outcome: { state: string; at: number } | null };
const choices: { value: Intensity; label: string; limit: number; detail: string }[] = [
  { value: "basic", label: "基础", limit: 2, detail: "按日程推进日常活动" },
  { value: "standard", label: "标准", limit: 8, detail: "额外推进至少间隔 2 小时" },
  { value: "rich", label: "丰富", limit: 12, detail: "更细致地推进同一活动" },
];

export function LifeIntensityPanel({ roleId, backendPath, refreshRevision = 0, onSaved, estimate, workspace = false, readOnly = false, estimateStatus = "loading" }: { roleId: number; backendPath?: string; refreshRevision?: number; onSaved?: () => void; estimate?: Estimate | null; estimateStatus?: EstimateReadStatus; workspace?: boolean; readOnly?: boolean }) {
  const scope = `${backendPath ?? ""}:${roleId}`;
  const [snapshot, setSnapshot] = useState<{ scope: string; value: Status } | null>(null);
  const { notice, showError, clearNotice } = useT2Notice();
  const [failure, setFailure] = useState<{ scope: string; message: string; operation: "read" | "save" } | null>(null);
  const [pendingChoice, setPendingChoice] = useState<{ scope: string; intensity: Intensity } | null>(null);
  const [savingScope, setSavingScope] = useState<string | null>(null);
  const [loadingScope, setLoadingScope] = useState<string | null>(null);
  const [clock, setClock] = useState(businessNow);
  const state = snapshot?.scope === scope ? snapshot.value : null;
  const error = failure?.scope === scope ? failure.message : "";
  useEffect(() => { if (error) showError(error); else clearNotice(); }, [error, showError, clearNotice]);
  const busy = savingScope === scope;
  const loading = loadingScope === scope;
  const active = useRef<{ scope: string; controller: AbortController } | null>(null);
  const pendingRead = useRef<BoundedRead | null>(null);
  const saving = useRef(false);
  const queuedRead = useRef(false);
  const attempted = useRef(new Set<number>());

  const read = useCallback(async function readStatus(afterPending = false) {
    const owner = active.current;
    if (!owner || owner.scope !== scope || owner.controller.signal.aborted) return;
    if (saving.current || pendingRead.current) {
      if (saving.current || afterPending) queuedRead.current = true;
      return;
    }
    const ticket = { controller: new AbortController(), timedOut: false };
    const stop = () => ticket.controller.abort();
    owner.controller.signal.addEventListener("abort", stop, { once: true });
    pendingRead.current = ticket;
    const isCurrent = () => active.current === owner && !owner.controller.signal.aborted && pendingRead.current === ticket;
    setLoadingScope(scope); setFailure(null);
    try {
      const value = await readWithinDeadline(ticket, () => request<Status>(`/proactive/life-intensity?role_id=${roleId}`,
        { backendPath, signal: ticket.controller.signal }), "生活强度读取超时，请刷新生活状态");
      if (isCurrent() && !ticket.controller.signal.aborted) setSnapshot({ scope, value });
    } catch (reason) {
      if (isCurrent()) setFailure({ scope, message: errorUserMessage(reason), operation: "read" });
    } finally {
      owner.controller.signal.removeEventListener("abort", stop);
      if (isCurrent()) {
        pendingRead.current = null;
        setLoadingScope(null);
        if (queuedRead.current) { queuedRead.current = false; void readStatus(); }
      }
    }
  }, [scope, roleId, backendPath]);

  useEffect(() => {
    const controller = new AbortController();
    active.current = { scope, controller };
    pendingRead.current = null; saving.current = false; queuedRead.current = false;
    attempted.current.clear();
    setSnapshot(null); setFailure(null); setSavingScope(null); setClock(businessNow());
    void read();
    return () => controller.abort();
  }, [scope, read]);
  useEffect(() => { void read(); }, [refreshRevision, read]);
  useEffect(() => {
    const updateClock = () => setClock(businessNow());
    const resume = () => {
      updateClock(); void read();
    };
    window.addEventListener("t2-business-clock", updateClock);
    const unsubscribeResume = subscribeVisibleResume(resume);
    return () => {
      window.removeEventListener("t2-business-clock", updateClock);
      unsubscribeResume();
    };
  }, [read]);
  const deadline = state?.next_eligible_at && Number.isFinite(state.next_eligible_at)
    && state.next_eligible_at > 0 ? state.next_eligible_at * 1000 : null;
  useEffect(() => {
    if (deadline === null || attempted.current.has(deadline)) return;
    const refreshOnce = () => {
      const now = businessNow();
      setClock(now);
      if (now < deadline) return;
      attempted.current.add(deadline);
      void read(true);
    };
    const delay = deadline - businessNow();
    if (delay <= 0) { refreshOnce(); return; }
    const timer = window.setTimeout(refreshOnce, Math.min(delay, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [deadline, scope, clock, read]);

  async function select(intensity: Intensity) {
    if (readOnly) return;
    const controller = active.current?.controller;
    if (!state || saving.current || busy || loading || !controller || controller.signal.aborted) return;
    if (intensity === state.intensity) return;
    saving.current = true;
    setPendingChoice({ scope, intensity });
    setSavingScope(scope); setFailure(null);
    try {
      const value = await request<Status>("/proactive/life-intensity", { backendPath, method: "PUT",
        signal: controller.signal, body: { role_id: roleId, lineage_id: state.lineage_id, intensity } });
      if (!controller.signal.aborted) { setSnapshot({ scope, value }); onSaved?.(); }
    } catch (reason) {
      if (!controller.signal.aborted) setFailure({ scope, message: errorUserMessage(reason), operation: "save" });
    } finally {
      if (!controller.signal.aborted) {
        saving.current = false; setSavingScope(null); setPendingChoice(null);
        if (queuedRead.current) { queuedRead.current = false; void read(); }
      }
    }
  }
  const selectedIntensity = pendingChoice?.scope === scope && busy ? pendingChoice.intensity : state?.intensity;
  const reason = state?.reason === "budget_paused" ? "账号Credits额度已用尽，生活暂时等待"
    : state?.reason === "daily_generation_limit" ? "等待下一次日常活动"
    : state?.reason === "generation_interval" ? "TA 正按自己的节奏过着，稍后继续"
    : "TA 正在过自己的生活";
  const eligibility = state ? lifeEligibilityHint(state) : undefined;
  const recoveryDue = deadline !== null && businessNow() >= deadline;
  const readFailed = !!error && failure?.operation === "read";
  const historical = !!state && (loading || readFailed || recoveryDue);
  const status = busy ? "正在保存…" : state && loading ? "正在刷新生活状态，以下为上次读取的结果"
    : state && readFailed ? "刷新失败，以下为上次读取的生活状态"
    : state && recoveryDue ? "恢复时间已到，等待确认当前生活状态"
    : state ? reason : error ? "暂时无法读取生活强度" : "正在读取生活强度…";
  return <section className={workspace ? "life-workspace-panel space-y-3" : "space-y-4"} aria-label="生活强度">
    <SceneReady state={state ? "ready" : error ? "error" : "pending"} />
    <fieldset className="life-intensity-options" disabled={readOnly || !state || loading} aria-busy={busy}
      onClickCapture={event => { if (busy) event.preventDefault(); }}
      onKeyDownCapture={event => {
        if (busy && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", " ", "Enter"].includes(event.key)) event.preventDefault();
      }}>
      <legend>生活强度</legend>
      <div>{choices.map(choice => <label key={choice.value} className="life-intensity-option t2-selection-radio" aria-disabled={busy || undefined} data-selected={selectedIntensity === choice.value}>
        <input type="radio" name={`life-intensity-${roleId}`} value={choice.value} checked={selectedIntensity === choice.value} aria-disabled={busy || undefined} onChange={() => void select(choice.value)} />
        <span className="life-intensity-name">{choice.label}<Check aria-hidden="true" /></span>
        <span className="life-intensity-quota"><strong>{choice.limit}</strong> 次 / 日</span>
        <span className="life-intensity-estimate">{estimate?.tiers?.[choice.value]?.cycle_percent ? percentRange(estimate.tiers[choice.value].cycle_percent!) : estimate?.billing_source === "custom" ? estimate.platform_fallback ? "自备模型 · 已允许平台备用" : "自备模型 · 无平台扣费" : estimate || estimateStatus !== "loading" ? "暂无法估算" : "正在读取估算…"}<small>每日预计占周期额度</small></span>
        <span className="life-intensity-hint">上限 · {choice.detail}</span>
      </label>)}</div>
    </fieldset>
    <T2StatusCard detail={state && <>{historical ? "上次读取：已进行" : "今日已进行"} {state.used} 次 · 当前上限 {state.limit} 次 · {state.local_date}{eligibility ? ` · ${eligibility}` : ""}</>}>{status}</T2StatusCard>
    {state && state.used > state.limit && <p className="text-xs text-muted-foreground">已用次数包含调低强度前的活动，今天不再新增活动。</p>}
    {state?.last_outcome?.state === "budget_paused" && <p className="text-sm">上次活动因账号Credits额度不足暂停。</p>}
    {state?.last_outcome?.state === "model_failed" && <p className="text-sm">上次活动处理失败。已有经历保留，下次有可用次数时重试。</p>}
    <div className="capability-panel-actions"><T2ContextPanel label="规则与用量"><dl className="space-y-4"><div><dt className="font-medium">共用额度</dt><dd className="text-muted-foreground">生活、记忆与聊天共用账号Credits池；生活强度与联系频率独立控制。</dd></div><div><dt className="font-medium">调整强度</dt><dd className="text-muted-foreground">不删除已有经历。已开始的活动仍可能完成并产生用量。</dd></div></dl></T2ContextPanel>
    {!workspace && <T2Button variant="secondary" disabled={busy || loading} onClick={() => void read()}>刷新生活状态</T2Button>}</div>
    <T2Toast message={notice.message} tone={notice.tone} durationMs={0} onDismiss={clearNotice} />
  </section>;
}
