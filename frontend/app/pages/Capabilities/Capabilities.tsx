import { optionalCapabilityPaths as optionalPaths, readCapability, saveCapabilitySetting } from "~/components/role/useCapabilitySetting";
import { CapabilityLifeOverview } from "./CapabilityLifeOverview";
import { T2Tabs } from "~/components/ui/t2-tabs";
import { useSceneNavigate } from "~/components/transition/SceneCut";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePanelFade } from "~/components/transition/usePanelFade";
import { SceneReady } from "~/components/transition/SceneCut";
import { useAccess } from "~/features/access/AccessProvider";
import { useParams, useSearchParams } from "react-router";
import { NoCompanionGuide } from "~/components/role/NoCompanionGuide";
import { useT2Notice } from "~/hooks/useT2Notice";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";
import { useAppConfig } from "~/hooks/useAppConfig";
import { useRosterRoleId } from "~/hooks/useRosterRoleId";
import { useAuthStore, useChatStore, useRoleStore, selectRoles } from "~/stores";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { T2Select } from "~/components/ui/t2-select";
import { T2Button } from "~/components/ui/t2-button";
import { T2Switch } from "~/components/ui/t2-switch";
import { T2Toast } from "~/components/ui/t2-toast";
import { ArrowLeft, ArrowUpRight, ChevronRight, RotateCw, ShieldCheck } from "lucide-react";
import { InterestProjectPanel } from "~/components/role/InterestProjectPanel";
import { DeepRecallPanel } from "~/components/role/DeepRecallPanel";
import { LifeIntensityPanel } from "~/components/role/LifeIntensityPanel";
import { SharingCapabilityPanel } from "~/components/role/SharingCapabilityPanel";
import { ProactivePreferencesPanel } from "~/components/role/ProactivePreferencesPanel";
import { localGameReadsEnabled } from "~/lib/api/transport";
import { errorUserMessage, isApiError } from "~/lib/api-error";
import { creditRatio, usageDate, usageTimezone } from "~/lib/usage-format";
import { creditNumber, type UsageOverviewData } from "~/features/settings/PersonalUsageOverview";
import { requestLocalPersonalSettings } from "~/features/settings/localPersonalSettings";
import { useRoleEditPageController } from "../RoleEdit/RoleEdit";
import { RelationshipSection } from "./RelationshipSection";
import {
  capabilityNodes,
  capabilityStateLabel,
  type CapabilityNodeId,
  type OptionalStates,
  type OptionalState,
  type OptionalToggle,
} from "./capabilityNodes";
import { CapabilityCostPreview, type Estimate, type EstimateReadStatus } from "./CapabilityCostPreview";
import { CapabilityUsage, NativeCapabilityUsage, type CapabilityUsageData } from "./CapabilityUsage";
import { readWithinDeadline } from "~/lib/read-within-deadline";
import { useUnsavedChanges, useUnsavedChangesScope } from "~/components/transition/UnsavedChangesProvider";
import { cn } from "~/lib/utils";
import "./capabilities.css";

export default function CapabilitiesPage() {
  const runtime = useAppConfig();
  const { id } = useParams();
  const roleId = useRosterRoleId(Number(id));
  const account = useAuthStore(state => state.user?.user_id);
  const session = useAuthStore(selectCurrentAuthSessionId);
  const world = useChatStore(state => state.conversationScopeByRoleId[roleId]);
  return <ScopedCapabilities key={`${account}:${session}:${runtime.backendPath}:${roleId}:${world?.chapterId}:${world?.lineageId}`} roleId={roleId} />;
}

type OptionalNode = keyof typeof optionalPaths;
const optionalNodes = Object.keys(optionalPaths) as OptionalNode[];

const capabilityGroups: ReadonlyArray<{
  id: string;
  title: string;
  subtitle: string;
  nodes: readonly CapabilityNodeId[];
}> = [
  { id: "daily", title: "日常生活", subtitle: "日程节奏、持续兴趣与近况分享", nodes: ["life", "interest", "sharing"] },
  { id: "memory", title: "记忆与日记", subtitle: "长期记忆与回忆", nodes: ["memory", "recall"] },
  { id: "dialogue", title: "对话与关系", subtitle: "对话方式与关系变化", nodes: ["dialogue", "affect"] },
];

function ScopedCapabilities({ roleId }: { roleId: number }) {
  const access = useAccess();
  const scope = useRoleEditPageController(roleId);
  const { runtime, routeRoleId, currentRole } = scope;
  const archived = Boolean(currentRole?.archived_at);
  const roles = useRoleStore(selectRoles);
  const currentListRole = roles.find(entry => entry.role_id === routeRoleId);
  const isSharedRole = Boolean(currentListRole?.shared || typeof currentListRole?.background_enabled === "boolean");
  const sharedLifeLabel = typeof currentListRole?.background_enabled === "boolean"
    ? (currentListRole.background_enabled ? "自主生活已开启" : "自主生活已暂停")
    : "按日程设置生效";
  const loadRoles = useRoleStore(state => state.loadRoles);
  useEffect(() => {
    if (runtime.remoteReady) void loadRoles(routeRoleId || undefined);
  }, [loadRoles, routeRoleId, runtime.remoteReady]);
  const user = useAuthStore(state => state.user);
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const native = localGameReadsEnabled();
  const timezone = usageTimezone(user);
  const navigate = useSceneNavigate();
  const [params, setParams] = useSearchParams();
  const requestedPanel = params.get("panel");
  const panel = requestedPanel === "preferences" || requestedPanel === "usage" ? requestedPanel : "tree";
  const selected = capabilityNodes.find(node => node.id === params.get("node"))?.id || "life";
  const [lifeEstimateStatus, setLifeEstimateStatus] = useState<EstimateReadStatus>("loading");
  const [lifeEstimate, setLifeEstimate] = useState<Estimate | null>(null);
  const [usageRevision, setUsageRevision] = useState(0);
  const [usageReading, setUsageReading] = useState(false);
  const [usageError, setUsageError] = useState("");
  const [usage, setUsage] = useState<CapabilityUsageData | null>(null);
  const [accountUsage, setAccountUsage] = useState<UsageOverviewData | null>(null);
  const [states, setStates] = useState<OptionalStates>({});
  const updateInterest = useCallback((value: OptionalState) => setStates(previous => ({ ...previous, interest: value })), []);
  const updateRecall = useCallback((value: OptionalState) => setStates(previous => ({ ...previous, recall: value })), []);
  const updateSharing = useCallback((value: OptionalState) => setStates(previous => ({ ...previous, sharing: value })), []);
  const [togglingNodes, setTogglingNodes] = useState<Partial<Record<OptionalNode, boolean>>>({});
  const togglePending = useRef<Partial<Record<OptionalNode, boolean>>>({});
  const toggleRequests = useRef<Partial<Record<OptionalNode, AbortController>>>({});
  const toggleBusy = Object.values(togglingNodes).some(Boolean);
  const [detailPending, setDetailPending] = useState(false);
  useEffect(() => () => {
    for (const controller of Object.values(toggleRequests.current)) controller?.abort();
  }, []);
  const [error, setError] = useState("");
  const [dismissedError, setDismissedError] = useState("");
  const [pendingReads, setPendingReads] = useState<Partial<Record<OptionalNode, boolean>>>({});
  const [readErrors, setReadErrors] = useState<Partial<Record<OptionalNode, string>>>({});
  const [failedToggle, setFailedToggle] = useState<OptionalNode | null>(null);
  const reading = Object.values(pendingReads).some(Boolean);
  const canManage = Boolean(currentRole && !archived && access.can("capabilities.manage") && (!isSharedRole || access.can("roles.manage")));
  const { notice, showNotice: setNotice, clearNotice } = useT2Notice();
  const captureOwner = useUiRequestOwner(routeRoleId, runtime.backendPath);
  const [reload, setReload] = useState(0);
  const [preferenceBusy, setPreferenceBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [preferenceRevision, setPreferenceRevision] = useState(0);
  const { confirmDiscard } = useUnsavedChanges();
  useUnsavedChangesScope({
    active: dirty,
    saving: preferenceBusy,
    blockOnSamePath: true,
    title: "设置尚未保存",
    description: "离开会放弃本次修改。",
    confirmLabel: "放弃修改并离开",
    cancelLabel: "继续编辑",
    onDiscard: () => setDirty(false),
  });
  const detailRef = useRef<HTMLElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  usePanelFade(contentRef, panel);
  const mobileOverview = params.get("view") === "tree";
  const mobileDetail = params.has("node") && !mobileOverview;
  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
    if (!window.matchMedia("(max-width: 767px)").matches) return;
    if (mobileDetail) detailRef.current?.focus({ preventScroll: true });
    else if (mobileOverview) gridRef.current?.querySelector<HTMLButtonElement>(`[data-node="${selected}"]`)?.focus();
  }, [selected, mobileDetail, mobileOverview]);
  const refresh = useCallback(() => { setReload(value => value + 1); }, []);
  const saved = useCallback(() => { refresh(); setNotice("已保存"); }, [refresh, setNotice]);
  async function toggleNode(id: OptionalNode, enabled: boolean) {
    const state = states[id];
    if (!state?.lineage_id || pendingReads[id] || readErrors[id] || failedToggle === id || !canManage || togglePending.current[id]) return;
    togglePending.current[id] = true;
    setTogglingNodes(previous => ({ ...previous, [id]: true }));
    const isCurrent = captureOwner();
    const controller = new AbortController();
    toggleRequests.current[id] = controller;
    try {
      const value = await saveCapabilitySetting<OptionalState>(
        optionalPaths[id], routeRoleId,
        { ...state, lineage_id: state.lineage_id },
        enabled, runtime.backendPath, controller.signal,
      );
      if (isCurrent()) {
        setStates(previous => ({ ...previous, [id]: value }));
        setNotice("已保存");
      }
    } catch (reason) {
      if (isCurrent()) {
        setFailedToggle(id);
        setDismissedError("");
        setError(errorUserMessage(reason));
        if (isApiError(reason) && reason.errorCode === "COMMON-9009") refresh();
      }
    } finally {
      togglePending.current[id] = false;
      if (toggleRequests.current[id] === controller) delete toggleRequests.current[id];
      if (isCurrent()) setTogglingNodes(previous => ({ ...previous, [id]: false }));
    }
  }
  const toggleControls = Object.fromEntries(optionalNodes.map(id => [id, {
    enabled: !!states[id]?.enabled,
    busy: Boolean(togglingNodes[id]),
    disabled: !states[id]?.lineage_id || (selected === id && detailPending) || pendingReads[id] || Boolean(togglingNodes[id]) || !!readErrors[id] || failedToggle === id || !canManage,
    onChange: (enabled: boolean) => void toggleNode(id, enabled),
  }])) as Record<OptionalNode, OptionalToggle>;
  useEffect(() => {
    if (!runtime.remoteReady || !routeRoleId) return;
    const isCurrent = captureOwner();
    let active = true;
    setError(""); setDismissedError(""); setFailedToggle(null);
    setReadErrors({});
    setPendingReads({ interest: true, recall: true, sharing: true });
    const controllers = optionalNodes.map(id => {
      const controller = new AbortController();
      void readCapability<OptionalState>(optionalPaths[id], routeRoleId, runtime.backendPath, { controller, timedOut: false })
        .then(value => {
          if (active && isCurrent()) setStates(previous => ({ ...previous, [id]: value }));
        }, reason => {
          if (active && isCurrent()) setReadErrors(previous => ({ ...previous, [id]: errorUserMessage(reason) }));
        }).finally(() => {
          if (active && isCurrent()) setPendingReads(previous => ({ ...previous, [id]: false }));
        });
      return controller;
    });
    return () => { active = false; controllers.forEach(controller => controller.abort()); };
  }, [runtime.remoteReady, runtime.backendPath, routeRoleId, reload, captureOwner]);
  useEffect(() => {
    if (!runtime.remoteReady || !routeRoleId) return;
    const controller = new AbortController();
    const isCurrent = captureOwner();
    let active = true;
    setUsageReading(true); setUsageError("");
    const task = native
      ? readWithinDeadline({ controller, timedOut: false }, () => requestLocalPersonalSettings<UsageOverviewData>({
        path: "/personal-usage", method: "GET", backendPath: runtime.backendPath,
        accountId: user?.user_id, sessionId, signal: controller.signal,
      }), "账号用量读取超时").then(value => { if (active && isCurrent()) setAccountUsage(value); })
      : readCapability<CapabilityUsageData>("capability-tree", routeRoleId, runtime.backendPath, { controller, timedOut: false })
        .then(value => { if (active && isCurrent()) setUsage(value); });
    void task.catch(reason => { if (active && isCurrent()) setUsageError(errorUserMessage(reason)); })
      .finally(() => { if (active && isCurrent()) setUsageReading(false); });
    return () => { active = false; controller.abort(); };
  }, [runtime.remoteReady, runtime.backendPath, routeRoleId, reload, usageRevision, captureOwner, native, user?.user_id, sessionId]);
  const refreshWorkspace = () => { setDirty(false); refresh(); setPreferenceRevision(value => value + 1); scope.setRelationshipReloadGeneration(value => value + 1); };
  const requestRefresh = () => {
    if (!dirty) {
      refreshWorkspace();
      return;
    }
    void confirmDiscard({
      title: "放弃修改并重新读取？",
      description: "重新读取会丢弃当前尚未保存的相处偏好。",
      confirmLabel: "放弃修改并刷新",
      cancelLabel: "继续编辑",
    }).then(confirmed => {
      if (confirmed) refreshWorkspace();
    });
  };
  const choosePanel = (value: string) => setParams(previous => { const next = new URLSearchParams(previous); next.set("panel", value); return next; });
  const chooseNode = (value: CapabilityNodeId) => {
    setParams(previous => { const next = new URLSearchParams(previous); next.set("node", value); next.set("panel", "tree"); next.delete("view"); return next; });
  };
  async function openRolePage(path: string) {
    if (!access.canVisit(path)) return;
    if (path === "/memory") { navigate(`/memory?role_id=${routeRoleId}`); return; }
    if (archived) return;
    const isCurrent = captureOwner();
    try {
      if (runtime.roleId !== routeRoleId) await useRoleStore.getState().activateRole(routeRoleId, runtime.backendPath);
      if (isCurrent()) navigate(path);
    } catch (reason) { if (isCurrent()) setError(errorUserMessage(reason)); }
  }
  const returnToOverview = () => {
    setParams(previous => { const next = new URLSearchParams(previous); next.set("view", "tree"); return next; });
  };
  const node = capabilityNodes.find(item => item.id === selected)!;
  const branch = ["life", "interest", "sharing"].includes(selected) ? "日常生活" : ["memory", "recall"].includes(selected) ? "记忆与日记" : "对话与关系";
  const props = { workspace: true, roleId: routeRoleId, backendPath: runtime.backendPath, refreshRevision: reload, onSaved: saved };
  const hasAccountCycle = accountUsage && accountUsage.account_usage_status !== "unavailable";
  const cycle = native ? hasAccountCycle ? accountUsage.cycle : null : usage?.cycle;
  const total = native ? hasAccountCycle ? accountUsage.usage : null : usage?.total;
  const usageStale = Boolean(usageError || accountUsage?.account_usage_status === "cached");
  const cycleRatio = total && cycle && cycle.configured !== false && Number(cycle.grant) > 0
    ? creditRatio(total.credits, cycle.grant)
    : null;
  const meterPercent = cycleRatio ? Math.min(100, Math.max(0, cycleRatio.value)) : 0;

  return <div className="capabilities-page"><SceneReady state={!runtime.remoteReady ? "pending" : !routeRoleId ? "empty" : error ? "error" : panel === "usage" && usageReading && !usage && !accountUsage ? "pending" : "ready"} />
    <h1 className="sr-only">能力</h1>
    <T2Toast message={error !== dismissedError ? error : notice.message || scope.operationToast} tone={error !== dismissedError ? "error" : notice.message ? notice.tone : scope.operationTone} durationMs={error !== dismissedError ? 0 : 5000} action={error !== dismissedError ? { label: "重新读取", onClick: requestRefresh } : undefined} onDismiss={() => { setDismissedError(error); clearNotice(); scope.dismissOperationToast(); }} />
    <div className="capabilities-toolbar">
      <T2Tabs id="capabilities-tabs" panelId="capabilities-panel" aria-label="能力页面" className="capabilities-tabs" value={panel}
        options={[{ value: "tree", label: "能力概览" }, { value: "preferences", label: "相处偏好" }, { value: "usage", label: "用量" }]}
        onValueChange={value => { if (value !== panel) choosePanel(value); }} />
      <div className="capabilities-scope"><T2Select aria-label="能力所属角色" className="capabilities-role" value={routeRoleId ? String(routeRoleId) : undefined} placeholder="选择角色"
        options={roles.map(role => ({ value: String(role.role_id), label: `${role.role_name}${role.archived_at ? " · 已暂停" : ""}` }))} onValueChange={roleId => navigate(`/capabilities/${roleId}?${params}`)} /><T2Button variant="ghost" aria-label="刷新当前角色工作区" disabled={reading || usageReading || toggleBusy || preferenceBusy} onClick={requestRefresh}><RotateCw className="size-5" aria-hidden="true" /></T2Button></div>
    </div>
    <div ref={contentRef} id="capabilities-panel" role="tabpanel" aria-labelledby={`capabilities-tabs-${panel}`} className="capabilities-content soft-scrollbar" data-panel={panel}>
    {(usage || Object.keys(states).length > 0) && (reading || usageReading || Object.values(readErrors).some(Boolean) || usageError) && <p role="status" className="sr-only">{reading || usageReading ? "正在重新读取，能力状态与用量暂为上次读取的结果。" : "部分能力状态或用量读取失败，保留上次结果；当前状态待确认。"}</p>}
    {!routeRoleId ? (
      <NoCompanionGuide
        eyebrow="能力"
        title="尚未选择角色"
        description="选择或创建角色后，可以在这里调整 TA 的日常安排和相处方式。"
        returnTo="/capabilities"
      />
    ) : <>
      {panel !== "preferences" && panel !== "usage" && <div className="capability-workspace" data-mobile-detail={mobileDetail}>
        <section className="capabilities-credits-banner" aria-label="30天周期额度消耗" aria-busy={usageReading}>
          <div className="capabilities-credits-meta">
            <div>
              <span className="capabilities-credits-eyebrow">
                {cycle ? `${native ? "账号用量" : "账号周期"} · ${usageDate(cycle.starts_at, timezone)}—${usageDate(cycle.ends_at, timezone)}` : native ? "账号用量" : "30 天周期额度消耗"}
                {total && usageStale ? <small className="capabilities-credits-stale">暂显示上次结果</small> : null}
              </span>
              <div className="capabilities-credits-value">
                {total ? (
                  <>
                    <strong>{creditNumber(total.credits)}</strong>
                    <span>credits</span>
                    <small>{total.calls} 次调用{cycleRatio ? ` · 占周期额度 ${cycleRatio.label}` : " · 未分配额度"}</small>
                  </>
                ) : (
                  <small>{usageError || accountUsage?.account_usage_status === "unavailable" ? "本周期用量暂不可用" : "正在统计周期用量…"}</small>
                )}
              </div>
            </div>
            <div className="capabilities-credits-actions">
                {usageError || accountUsage?.account_usage_status === "unavailable" ? (
                <T2Button variant="ghost" size="sm" onClick={() => setUsageRevision(value => value + 1)}>
                  刷新额度
                </T2Button>
              ) : null}
              <T2Button variant="ghost" size="sm" onClick={() => choosePanel("usage")}>
                用量明细<ArrowUpRight className="size-3.5" aria-hidden="true" />
              </T2Button>
            </div>
          </div>
          {cycleRatio && <div
            className="capabilities-credits-track"
            role="meter"
            aria-label={native ? "账号30天周期额度占比" : "当前角色30天周期额度占比"}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={meterPercent}
            aria-valuetext={cycleRatio.label}
          >
            <span style={{ width: `${meterPercent}%` }} />
          </div>}
        </section>

        <div ref={gridRef} className="capabilities-overview">
          <nav className="capabilities-grid" aria-label="能力概览">
            {capabilityGroups.map(group => {
              const groupActive = group.nodes.includes(selected);
              return (
                <section key={group.id} className={cn("capabilities-card", groupActive && "is-active")} aria-label={group.title}>
                  <header className="capabilities-card-header">
                    <div>
                      <h2>{group.title}</h2>
                      <p>{group.subtitle}</p>
                    </div>
                  </header>
                  <div className="capabilities-card-list">
                    {group.nodes.map(id => {
                      const item = capabilityNodes.find(entry => entry.id === id)!;
                      const state = states[id as keyof OptionalStates];
                      const status = readErrors[id as keyof OptionalStates]
                        ? state ? "更新失败 · 暂显示旧值" : "读取失败"
                        : capabilityStateLabel(state);
                      const control = toggleControls[id as OptionalNode];
                      const sharedLifeRow = isSharedRole && id === "life";
                      const rowStatus = sharedLifeRow
                        ? sharedLifeLabel
                        : item.core
                          ? "始终开启"
                          : status;
                      return (
                        <div key={id} className="capability-card-row">
                          <T2Button
                            variant="ghost"
                            aria-pressed={selected === id}
                            aria-controls="capability-inspector"
                            data-node={id}
                            aria-label={`${item.label}，${rowStatus}`}
                            onClick={() => chooseNode(id)}
                            className={cn(
                              "capability-node-btn",
                              selected === id && "is-selected",
                              (sharedLifeRow ? Boolean(currentListRole?.background_enabled) : state?.enabled) && "is-enabled",
                            )}
                          >
                            <span className="capability-node-icon"><item.icon aria-hidden="true" /></span>
                            <span className="capability-node-copy">
                              <strong>{item.label}</strong>
                              <span>{item.core && !sharedLifeRow ? <><ShieldCheck aria-hidden="true" />始终开启</> : rowStatus}</span>
                            </span>
                            <ChevronRight className="capability-node-arrow" aria-hidden="true" />
                          </T2Button>
                          {!item.core && control ? (
                            <T2Switch
                              aria-label={`${item.label}开关`}
                              checked={control.enabled}
                              disabled={control.disabled}
                              aria-busy={control.busy}
                              onCheckedChange={control.onChange}
                            />
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </nav>
        </div>

        <section id="capability-inspector" ref={detailRef} tabIndex={-1} className="capability-detail soft-scrollbar" aria-label={`${node.label}详情`}>
          <T2Button variant="ghost" className="capability-mobile-back" onClick={returnToOverview}><ArrowLeft className="size-4" aria-hidden="true" />能力概览</T2Button>
          <header className={selected === "life" && !isSharedRole ? "sr-only" : "capability-detail-heading"}>
            <span className="capability-detail-icon"><node.icon aria-hidden="true" /></span>
            <div>
              <div className="capability-context">
                {branch !== node.label && <>{branch}<ChevronRight className="size-3" aria-hidden="true" /></>}
                {isSharedRole && selected === "life"
                  ? sharedLifeLabel
                  : node.core
                    ? "核心能力 · 始终开启"
                    : "可选能力"}
              </div>
              <h2>{node.label}</h2>
            </div>
          </header>
          <div className="capability-detail-body">
          {selected === "life" && (isSharedRole ? (
            <div className="space-y-3 text-sm leading-6">
              <p className="text-muted-foreground">
                当前角色使用账号共享存档，{sharedLifeLabel}。可在「日程」页统一开启或暂停 TA 的自主生活。
              </p>
              {!archived && access.canVisit("/schedule") ? (
                <T2Button variant="outline" onClick={() => void openRolePage("/schedule")}>
                  前往日程管理自主生活
                </T2Button>
              ) : null}
            </div>
          ) : (
            <LifeIntensityPanel {...props} readOnly={!canManage} estimate={lifeEstimate} estimateStatus={lifeEstimateStatus} />
          ))}
          {selected === "interest" && <InterestProjectPanel {...props} onStateChange={updateInterest} toggleControl={toggleControls.interest} onPendingChange={setDetailPending} />}
          {selected === "recall" && <DeepRecallPanel {...props} onStateChange={updateRecall} toggleControl={toggleControls.recall} onPendingChange={setDetailPending} />}
          {selected === "sharing" && <><SharingCapabilityPanel {...props} onStateChange={updateSharing} toggleControl={toggleControls.sharing} onPendingChange={setDetailPending} /><T2Button variant="outline" size="sm" onClick={() => choosePanel("preferences")}>设置主动联系与免打扰</T2Button></>}
          {["life", "interest", "sharing", "recall"].includes(selected) && <CapabilityCostPreview key={`${routeRoleId}:${selected}`} roleId={routeRoleId} backendPath={runtime.backendPath} node={selected} revision={reload} onEstimate={selected === "life" ? setLifeEstimate : undefined} onEstimateStatus={selected === "life" ? setLifeEstimateStatus : undefined} />}
          {selected === "life" && <CapabilityLifeOverview roleId={routeRoleId} backendPath={runtime.backendPath} revision={reload} data={usage} usageError={usageError} reading={usageReading} onOpenSchedule={!archived && !isSharedRole ? () => void openRolePage("/schedule") : undefined} onOpenAccountUsage={native ? () => choosePanel("usage") : undefined} />}
          {selected === "affect" && <RelationshipSection scope={scope} mode="state" />}
          </div>
          {selected === "memory" && <div className="capability-detail-body"><p className="text-sm leading-6">记住你们聊过的事和已经发生的经历。记错时，你可以更正。</p>{access.canVisit("/memory") && <T2Button variant="outline" onClick={() => void openRolePage("/memory")}>查看记忆</T2Button>}</div>}
          {selected === "dialogue" && <div className="capability-detail-body space-y-4 text-sm leading-6"><p className="text-muted-foreground">使用角色资料中的背景、说话方式与规则。</p>{!archived && access.canVisit("/chat") && <T2Button variant="outline" onClick={() => void openRolePage("/chat")}>返回聊天</T2Button>}</div>}
        </section>
      </div>}
      {panel === "preferences" && <div className="capability-preferences"><div className="capability-preference-section"><ProactivePreferencesPanel shared={isSharedRole} readOnly={!canManage} key={preferenceRevision} roleId={routeRoleId} roleName={currentRole?.role_name || ""} backendPath={runtime.backendPath} enabled={runtime.remoteReady} sharingEnabled={states.sharing?.enabled} onOpenSharing={() => chooseNode("sharing")} onDirtyChange={setDirty} onBusyChange={setPreferenceBusy} onSaved={message => { refresh(); scope.setRelationshipReloadGeneration(value => value + 1); setNotice(message); }} /></div></div>}
      {panel === "usage" && (native
        ? <NativeCapabilityUsage data={accountUsage} reading={usageReading} error={usageError} onRefresh={() => setUsageRevision(value => value + 1)} />
        : <CapabilityUsage roleName={currentRole?.role_name} backendPath={runtime.backendPath} error={usageError} data={usage} onRefresh={() => setUsageRevision(value => value + 1)} />)}
    </>}
    </div>
  </div>;
}
