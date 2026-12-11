import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { useAuthStore } from "~/stores/authStore";
import { useAppConfig } from "~/hooks/useAppConfig";
import { DependencyRetry } from "./SettingsResourceState";
import { SceneReady } from "~/components/transition/SceneCut";
import { T2Label } from "~/components/ui/t2-label";
import { T2Help } from "~/components/ui/t2-help";
import { useEffect, useId, useRef, useState } from "react";
import { DropdownMenu } from "radix-ui";
import { gatewayAddress } from "./gatewayAddress";
import { syncPrivateCatalog } from "./privateCatalogSync";
import { Ellipsis, Plus, Pencil, Trash2, ChevronRight, Server } from "lucide-react";
import { T2Button } from "~/components/ui/t2-button";
import { T2Input } from "~/components/ui/t2-input";
import { T2Select } from "~/components/ui/t2-select";
import { T2Segment } from "~/components/ui/t2-segment";
import { T2Checkbox } from "~/components/ui/t2-checkbox";
import { SettingsDialog as ThemedDialog } from "./SettingsDialog";
import {
  MODEL_PURPOSES,
  MODEL_PURPOSE_PARENTS,
  READONLY_PLATFORM_PURPOSES,
  type MemoryRetrievalMode,
  type ModelPurpose,
  type ModelPurposeItem,
  type PackageRoute,
  type PersonalModels,
  type PersonalRoute,
  type PrivateConnection,
} from "~/lib/api/access";
import { PrivateModelProbe } from "./ModelProbe";
import { useSettingsResource, type SettingsApi } from "./useSettingsApi";
import { PrivateModelPicker } from "./PrivateModelPicker";
import { localPersonalSettingsEnabled } from "./localPersonalSettings";
import { ModelRouteFields } from "./ModelRouteFields";
import { CreditRulesTrigger } from "~/components/usage/CreditRulesDialog";
import { formatRoutePricing, isSearchApiRoute } from "~/lib/credit-pricing";
import {
  buildPlatformCatalogGroups,
  formatPlatformRouteModel,
  getPurposeLabel,
  isConfiguredPlatformRoute,
  isPersonalGroupCustomized,
  isPlatformChildOverridden,
  personalChildDiffersFromParent,
  resolvePlatformPackageRoute,
} from "./modelHierarchy";
import { ModelTrackDeck } from "./ModelTrackDeck";

const emptyRoute = (purpose: ModelPurpose, source: "platform" | "inherit" = "platform"): PersonalRoute => ({
  purpose, source, model_name: "", connection_id: null, thinking: false, web_search_adapter: "",
});

const NATIVE_PLATFORM_FALLBACK_PURPOSES = new Set<ModelPurpose>(["vision"]);

export function supportsPlatformFallback(purpose: ModelPurpose, local: boolean) {
  return purpose !== "embedding" && (!local || NATIVE_PLATFORM_FALLBACK_PURPOSES.has(purpose));
}

export function resolvePlatformPurpose(purpose: ModelPurpose, _local = true): ModelPurpose {
  return purpose;
}

export { isConfiguredPlatformRoute, formatPlatformRouteModel };

function routePayload(item: PersonalRoute, local: boolean) {
  const { purpose, source, connection_id, model_name, thinking, web_search_adapter, fallback_to_platform } = item;
  if (source !== "custom") return { purpose, source };
  return {
    purpose,
    source,
    connection_id,
    model_name,
    thinking,
    fallback_to_platform: supportsPlatformFallback(purpose, local) ? Boolean(fallback_to_platform) : false,
    ...(local ? {} : { web_search_adapter }),
  };
}

function requestEndpoints(baseUrl: string, protocol: "openai" | "anthropic" = "openai") {
  if (protocol === "anthropic") {
    return {
      chat: `${baseUrl}/messages`,
      models: `${baseUrl}/models`,
      embedding: "不支持（Anthropic 协议仅用于对话）",
    };
  }
  return {
    chat: `${baseUrl}/chat/completions`,
    models: `${baseUrl}/models`,
    embedding: `${baseUrl}/embeddings`,
  };
}

function renderRouteFeeTooltip({
  rateText,
  sourceText,
  flagText,
}: {
  rateText: string;
  sourceText?: string | null;
  flagText?: string | null;
}) {
  return (
    <div>
      <p className="font-medium text-foreground">{rateText}</p>
      {sourceText || flagText ? (
        <p className="mt-1 text-xs text-muted-foreground">
          {sourceText ? `来源：${sourceText}` : ""}
          {sourceText && flagText ? " · " : ""}
          {flagText || ""}
        </p>
      ) : null}
    </div>
  );
}

export function PersonalModelSettings({ api, panel, onOpenConnections }: { api: SettingsApi; panel: "personal" | "connections"; onOpenConnections?: () => void }) {
  const { backendPath } = useAppConfig();
  const accountId = useAuthStore(state => state.user?.user_id ?? "");
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  return <ScopedPersonalModelSettings key={JSON.stringify([backendPath, accountId, sessionId])} api={api} panel={panel} onOpenConnections={onOpenConnections} />;
}

function ScopedPersonalModelSettings({ api, panel, onOpenConnections }: { api: SettingsApi; panel: "personal" | "connections"; onOpenConnections?: () => void }) {
  const { roleId } = useAppConfig();
  const listId = useId();
  const local = localPersonalSettingsEnabled();
  const resource = useSettingsResource<PersonalModels>(api, "/my/models");
  useEffect(() => { window.addEventListener("t2:package-changed", resource.reload); return () => window.removeEventListener("t2:package-changed", resource.reload); }, [resource.reload]);
  const [retrievalDraft, setRetrievalDraft] = useState<MemoryRetrievalMode | null>(null);
  const [editing, setEditing] = useState<PersonalRoute | null>(null);
  const editingBaseline = useRef<PersonalRoute | null>(null);
  const [connection, setConnection] = useState<PrivateConnection | "new" | null>(null);
  const [remove, setRemove] = useState<PrivateConnection | null>(null);
  const [assigning, setAssigning] = useState<PrivateConnection | null>(null);
  const [platformCatalogOpen, setPlatformCatalogOpen] = useState(false);
  const [refreshRequested, setRefreshRequested] = useState(false);
  const [probeConnection, setProbeConnection] = useState<PrivateConnection | null>(null);
  const [probeModel, setProbeModel] = useState("");
  const [expandedParents, setExpandedParents] = useState<Record<string, boolean>>({});
  const [catalogExpandedParents, setCatalogExpandedParents] = useState<Record<string, boolean>>({});
  const editingOpen = Boolean(editing);
  const { reload } = resource;
  useEffect(() => { if (editingOpen) reload(); }, [editingOpen, reload]);
  if (!resource.data) return <div className="settings-loading"><SceneReady state={resource.error ? "error" : "pending"} /><p role="status">{resource.error || "读取中…"}</p>{resource.error && <T2Button onClick={resource.reload} variant="outline">重试</T2Button>}</div>;
  const data = resource.data;
  const platformPackage = data.platform_package;
  const platformRoutes = platformPackage?.routes ?? [];
  const syncStatus = data.platform_package_sync_status;
  const hasKnownPlatformPackage = syncStatus === "fresh"
    || syncStatus === "cached"
    || Boolean(platformPackage && (platformPackage.id > 0 || platformPackage.revision_id > 0 || platformRoutes.length > 0));
  const parents: Partial<Record<ModelPurpose, ModelPurpose>> = {
    ...MODEL_PURPOSE_PARENTS,
    ...(data.route_parents ?? {}),
  };
  const readonlySet = new Set<ModelPurpose>(
    data.readonly_purposes?.length ? data.readonly_purposes : READONLY_PLATFORM_PURPOSES,
  );
  const rawEditablePurposes: ModelPurposeItem[] = MODEL_PURPOSES.filter(
    item => !readonlySet.has(item.value) && (!data.purposes.length || data.purposes.includes(item.value)),
  );
  const purposeLabel = (purpose: ModelPurpose) => getPurposeLabel(purpose, rawEditablePurposes);
  const topLevelPurposes = rawEditablePurposes.filter(item => !parents[item.value]);
  const childrenOf = (parentValue: ModelPurpose) =>
    rawEditablePurposes.filter(child => parents[child.value] === parentValue);
  const purposes = topLevelPurposes.flatMap(item => [item, ...childrenOf(item.value)]);
  const readonlyPurposes = (data.readonly_purposes?.length ? data.readonly_purposes : READONLY_PLATFORM_PURPOSES)
    .map(value => MODEL_PURPOSES.find(item => item.value === value) ?? { value, label: getPurposeLabel(value) });
  const savedRoute = (purpose: ModelPurpose): PersonalRoute => {
    const fallback = emptyRoute(purpose, parents[purpose] ? "inherit" : "platform");
    const found = data.routes.find(route => route.purpose === purpose);
    return found ? {
      ...fallback,
      ...found,
      model_name: found.model_name ?? "",
      web_search_adapter: found.web_search_adapter ?? "",
      thinking: Boolean(found.thinking),
    } : fallback;
  };
  const effectiveRoute = (route: PersonalRoute) => {
    const parent = parents[route.purpose];
    return route.source === "inherit" && parent ? savedRoute(parent) : route;
  };
  const resolvePlatformRoute = (purpose: ModelPurpose): PackageRoute | undefined => {
    const dispatchedPurpose = resolvePlatformPurpose(purpose, local);
    return resolvePlatformPackageRoute(platformRoutes, dispatchedPurpose, parents).route;
  };
  const describeRoute = (route: PersonalRoute) => {
    const effective = effectiveRoute(route);
    const fallback = effective.source === "custom"
      && supportsPlatformFallback(route.purpose, local) && Boolean(effective.fallback_to_platform);
    const platform = effective.source === "platform" ? resolvePlatformRoute(route.purpose) : undefined;
    const thinking = effective.source === "custom" ? Boolean(effective.thinking) : Boolean(platform?.thinking);
    const flagText = [thinking && "思考", fallback && "可备用"].filter(Boolean).join(" · ") || null;
    if (effective.source === "platform") {
      const emptyModel = hasKnownPlatformPackage ? "当前套餐未包含" : "由平台提供";
      return {
        effective, platform, flagText,
        modelText: platform ? formatPlatformRouteModel(platform) : emptyModel,
        rateText: platform
          ? (isSearchApiRoute(platform) ? "按搜索引擎 API 计费" : formatRoutePricing(platform))
          : "暂未同步单价",
      };
    }
    return {
      effective, platform, flagText,
      modelText: effective.model_name?.trim() || "未配置",
      rateText: fallback ? "不扣平台 Credits · 备用转平台时按平台单价计费" : "不扣平台 Credits",
    };
  };
  const packageSummary = `${data.group?.name || "当前套餐"} · ${platformPackage?.name || "平台模型"}`;
  const catalogGroups = buildPlatformCatalogGroups(platformRoutes);
  const fallbackRoute = editing ? resolvePlatformRoute(editing.purpose) : undefined;
  const fallbackModelLabel = fallbackRoute
    ? formatPlatformRouteModel(fallbackRoute)
    : (!hasKnownPlatformPackage ? "由平台提供" : "");
  const savedMode: MemoryRetrievalMode = data.memory_retrieval_mode ?? "hybrid";
  const mode = retrievalDraft ?? savedMode;
  const canSaveRetrieval = mode !== savedMode;
  const valid = resource.verified && (!editing || editing.source !== "custom" || Boolean(data.connections.some(item => item.id === editing.connection_id && item.enabled && item.has_api_key) && (editing.model_name ?? "").trim() && (editing.purpose !== "web_search" || ["application", "openai_responses", "openai_chat_search", "anthropic_web_search"].includes(editing.web_search_adapter))));
  const savedEditingRoute = editing ? savedRoute(editing.purpose) : null;
  const hasSavedChildOverride = Boolean(
    editing
    && savedEditingRoute
    && childrenOf(editing.purpose).some(child =>
      personalChildDiffersFromParent({
        parentSaved: savedEditingRoute,
        childSaved: savedRoute(child.value),
      }),
    ),
  );
  const routeChanged = Boolean(editing && savedEditingRoute && JSON.stringify(routePayload(editing, local)) !== JSON.stringify(routePayload(savedEditingRoute, local)));
  const dirty = routeChanged || hasSavedChildOverride;
  const draftChanged = Boolean(editing && editingBaseline.current
    && JSON.stringify(routePayload(editing, local)) !== JSON.stringify(routePayload(editingBaseline.current, local)));
  const openEditor = (route: PersonalRoute) => { editingBaseline.current = route; setEditing({ ...route }); };
  function connectionSaved(saved: PrivateConnection) {
    resource.setData(previous => {
      if (!previous) return previous;
      const found = previous.connections.some(item => item.id === saved.id);
      const connections = found ? previous.connections.map(item => item.id === saved.id ? saved : item) : [...previous.connections, saved];
      return { ...previous, connections };
    });
    setConnection(null);
  }
  const closeEditor = () => { setEditing(null); setAssigning(null); };
  const assignPurpose = (provider: PrivateConnection, purpose: ModelPurpose) => {
    const saved = data.routes.find(route => route.purpose === purpose && route.source === "custom" && route.connection_id === provider.id);
    setAssigning(provider);
    const route = saved ?? { ...emptyRoute(purpose), source: "custom" as const, connection_id: provider.id };
    if (assigning) setEditing({ ...route });
    else openEditor(route);
  };
  const syncingCatalog = Boolean(resource.loading);
  const requestCatalogRefresh = () => {
    setRefreshRequested(true);
    resource.reload();
  };
  const refreshStatusText = resource.error
    ? resource.error
    : syncingCatalog
      ? "正在联网同步当前套餐模型清单…"
      : syncStatus === "fresh"
        ? "已同步最新平台模型清单。"
        : syncStatus === "cached"
          ? "未能连接云端，当前仍显示本地缓存清单。"
          : "暂未获取到平台套餐明细。";
  return <>
    {panel === "personal" ? <>
      <div className="personal-package-card">
        <div className="personal-package-meta">
          <span className="personal-package-label">当前套餐</span>
          <strong>{packageSummary}</strong>
        </div>
        <div className="personal-model-toolbar-actions">
          <T2Button variant="ghost" size="sm" disabled={api.busy || syncingCatalog || Boolean(editing)} onClick={requestCatalogRefresh}>{syncingCatalog ? "刷新中…" : "刷新"}</T2Button>
          <CreditRulesTrigger variant="button" label="计费说明" routes={platformRoutes} cycleGrant={data.group?.credits_per_cycle ?? null} scopeLabel={platformPackage?.name || data.group?.name} quotaKind="configured" />
          <T2Button variant="outline" size="sm" disabled={api.busy || Boolean(editing)} onClick={() => { setRefreshRequested(false); setCatalogExpandedParents({}); setPlatformCatalogOpen(true); }}>查看平台模型</T2Button>
        </div>
      </div>
      <div className="personal-model-list" aria-label="模型用途">{topLevelPurposes.map(item => {
        const route = savedRoute(item.value);
        const { effective, modelText, rateText, flagText } = describeRoute(route);
        const source = effective.source === "platform" ? "平台模型"
          : data.connections.find(c => c.id === effective.connection_id)?.name || "自定义";
        const modelId = `${listId}-${item.value}-model`;
        const children = childrenOf(item.value);
        const expanded = Boolean(expandedParents[item.value]);
        const childTrackItems = children.map(child => {
          const childRoute = savedRoute(child.value);
          const childDisplay = describeRoute(childRoute);
          const childEffective = childDisplay.effective;
          const differs = personalChildDiffersFromParent({
            parentSaved: route,
            childSaved: childRoute,
            platformRoutes,
            childPurpose: child.value,
            routeParents: parents,
          });
          const childSource = childEffective.source === "platform"
            ? "跟随平台"
            : data.connections.find(c => c.id === childEffective.connection_id)?.name || "自定义";
          return {
            id: child.value,
            label: child.label,
            modelText: childDisplay.modelText,
            feeTooltip: renderRouteFeeTooltip({
              rateText: childDisplay.rateText,
              sourceText: childSource,
              flagText: childDisplay.flagText,
            }),
            feeLabel: `查看${child.label}模型费用`,
            overridden: differs,
            ariaLabel: `配置${child.label}`,
            disabled: api.busy,
            onEdit: () => openEditor(childRoute),
            modelId: `${listId}-${child.value}-model`,
            parentAttr: item.value,
          };
        });
        const customized = isPersonalGroupCustomized(
          route,
          childTrackItems.map(child => Boolean(child.overridden)),
        );
        const hasChildren = children.length > 0;
        return <ModelTrackDeck
          key={item.value}
          label={item.label}
          displayModel={hasChildren ? undefined : modelText}
          statusLabel={hasChildren ? (customized ? "自定义" : "跟随平台") : undefined}
          feeTooltip={hasChildren ? undefined : renderRouteFeeTooltip({
            rateText,
            sourceText: source,
            flagText,
          })}
          feeLabel={hasChildren ? undefined : `查看${item.label}模型费用`}
          customized={customized}
          expanded={expanded}
          onToggleExpanded={hasChildren ? () => setExpandedParents(prev => ({ ...prev, [item.value]: !prev[item.value] })) : undefined}
          toggleAriaLabel={`${expanded ? "收起" : "展开"}${item.label}子用途`}
          editAriaLabel={`配置${item.label}`}
          ariaDescribedBy={hasChildren ? undefined : modelId}
          disabled={api.busy}
          onEdit={() => openEditor(route)}
          modelId={modelId}
          bayCaption={`展开查看「${item.label}」下各项子用途 · 点击可单独调整`}
          children={childTrackItems}
        />;
      })}</div>
      {readonlyPurposes.length > 0 && (
        <section className="personal-readonly-models" aria-label="平台内置模型">
          <div className="personal-readonly-head">
            <span className="personal-readonly-title">平台内置能力</span>
            <span className="settings-caption">这些模型由平台提供，暂不支持替换为个人连接</span>
          </div>
          <div className="personal-readonly-list">
            {readonlyPurposes.map(item => {
              const matched = resolvePlatformPackageRoute(platformRoutes, item.value, parents).route;
              const modelText = matched
                ? formatPlatformRouteModel(matched)
                : hasKnownPlatformPackage ? "当前套餐未包含" : "由平台提供";
              const rateText = matched
                ? (isSearchApiRoute(matched) ? "按搜索引擎 API 计费" : formatRoutePricing(matched))
                : "暂未同步单价";
              return (
                <ModelTrackDeck
                  key={item.value}
                  label={item.label}
                  displayModel={modelText}
                  readOnly
                  feeTooltip={renderRouteFeeTooltip({
                    rateText,
                    sourceText: item.value === "embedding" ? "全站统一" : "平台托管",
                    flagText: matched?.thinking ? "思考" : null,
                  })}
                  feeLabel={`查看${item.label}模型费用`}
                />
              );
            })}
          </div>
        </section>
      )}
      <section className="personal-retrieval-card" aria-label="记忆检索配置">
        <div className="personal-retrieval-head">
          <div className="personal-retrieval-heading">
            <T2Label htmlFor="personal-memory-retrieval-select" className="personal-retrieval-title">记忆检索</T2Label>
            <T2Help label="查看记忆检索方式说明">
              <p><strong>混合检索（语义 + 全文）</strong>：同时理解语义和匹配关键词（默认推荐），既能找到换了说法的记忆，也能准确查到人名、日期和专有名词。</p>
              <p className="mt-1.5"><strong>仅全文检索</strong>：只按关键词查找，不消耗向量 Credits；换一种说法时可能搜不到。</p>
              <p className="mt-1.5"><strong>仅语义检索</strong>：只按语义相近度查找，适合模糊回忆，但查精确人名或编号不如混合检索稳妥。</p>
              <p className="mt-1.5">使用混合或仅语义检索时，检索文字会发往平台处理，可能消耗 Credits。原先使用本机向量检索的设置，升级后会自动切换为混合检索。</p>
            </T2Help>
          </div>
          {savedMode !== "full_text" && roleId > 0 && (
            <T2Button variant="ghost" size="sm" disabled={api.busy || !resource.verified} onClick={() => void api.change(async () => {
              const rebuild = await api.call<{ status: string }>(`/my/models/memory-index/${roleId}/rebuild`, "POST");
              if (rebuild.status !== "queued") throw new Error("无法启动向量索引重建，请检查检索方式与存储配置。");
            }, "已提交当前角色的索引重建")}>重建当前角色索引</T2Button>
          )}
        </div>
        <div className="personal-retrieval-controls">
          <T2Select id="personal-memory-retrieval-select" aria-label="记忆检索" value={mode}
            options={[
              { value: "hybrid", label: "混合检索（语义 + 全文）" },
              { value: "full_text", label: "仅全文检索" },
              { value: "semantic", label: "仅语义检索" },
            ]}
            disabled={api.busy || !resource.verified}
            onValueChange={value => setRetrievalDraft(value === "full_text" || value === "semantic" ? value : "hybrid")} />
          <T2Button variant="outline" disabled={api.busy || !resource.verified || !canSaveRetrieval}
            onClick={() => void api.change(async () => {
              const saved = await api.call<{ mode: MemoryRetrievalMode }>("/my/models/memory-retrieval", "PUT", { mode });
              resource.setData(previous => previous && {
                ...previous,
                memory_retrieval_mode: saved.mode,
              });
              setRetrievalDraft(null);
            }, "已保存记忆检索方式")}>保存检索方式</T2Button>
        </div>
      </section>
    </> : <>
      <div className="provider-list">{data.connections.map(item => {
        const uses = purposes.filter(p => data.routes.some(r => r.purpose === p.value && r.source === "custom" && r.connection_id === item.id));
        const protocol = item.protocol === "anthropic" ? "anthropic" : "openai";
        return <article key={item.id} className="provider-card">
          <Server className="provider-symbol" aria-hidden="true" />
          <div className="provider-main"><div className="provider-title"><strong>{item.name}</strong><span className="provider-status" data-state={!item.enabled ? "off" : item.has_api_key ? "configured" : "missing"}>{!item.enabled ? "已停用" : item.has_api_key ? "已配置" : "缺少密钥"}</span><span className="provider-protocol settings-caption">{protocol === "anthropic" ? "Anthropic" : "OpenAI"}</span></div><p className="provider-address">{item.base_url}</p><div className="provider-uses">{uses.length ? uses.map(p => <button key={p.value} onClick={() => openEditor(data.routes.find(r => r.purpose === p.value)!)}>{p.label}<ChevronRight aria-hidden="true" /></button>) : <span>未分配用途</span>}</div></div>
          <div className="provider-actions">
            <T2Button variant="outline" aria-label={`为${item.name}分配用途`} disabled={api.busy || !item.enabled || !item.has_api_key} onClick={() => assignPurpose(item, "chat")}>分配用途</T2Button>
            <T2Button variant="ghost" aria-label={`测试${item.name}`} disabled={api.busy || !item.enabled || !item.has_api_key} onClick={() => {
              setProbeConnection(item);
              setProbeModel(data.routes.find(route => route.source === "custom" && route.connection_id === item.id)?.model_name ?? "");
            }}>测试</T2Button>
            <DropdownMenu.Root><DropdownMenu.Trigger asChild>
              <T2Button variant="ghost" size="icon" aria-label={`${item.name}更多操作`} disabled={api.busy}><Ellipsis aria-hidden="true" /></T2Button>
            </DropdownMenu.Trigger><DropdownMenu.Portal><DropdownMenu.Content align="end" sideOffset={4} className="provider-menu surface-float">
              <DropdownMenu.Item disabled={!item.enabled || !item.has_api_key} onSelect={() => void api.change(async () => {
                const catalog = await syncPrivateCatalog(api.call, item.id, item.revision);
                api.notify(catalog.state === "error" ? "同步失败，仍可手填模型或使用已有目录" : `已同步 ${catalog.models.length} 个模型`, catalog.state === "error" ? "error" : undefined);
              }, "")}>同步目录</DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => setConnection(item)}><Pencil aria-hidden="true" />编辑连接</DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => setRemove(item)}><Trash2 aria-hidden="true" />删除连接</DropdownMenu.Item>
            </DropdownMenu.Content></DropdownMenu.Portal></DropdownMenu.Root>
          </div>
        </article>;
      })}<button className="provider-add" disabled={api.busy} onClick={() => setConnection("new")}><Plus aria-hidden="true" /><span>添加模型供应商</span></button></div>
    </>}
    {probeConnection && <ThemedDialog open title={`测试 ${probeConnection.name}`} confirmLabel="完成" cancelLabel={null} onClose={() => setProbeConnection(null)} onConfirm={() => setProbeConnection(null)} secondaryAction={<PrivateModelProbe api={api} connectionId={probeConnection.id} revision={probeConnection.revision} model={probeModel} />}><PrivateModelPicker api={api} connectionId={probeConnection.id} revision={probeConnection.revision} value={probeModel} onChange={setProbeModel} id="probe-private-model" /></ThemedDialog>}
    {editing && !connection && <ThemedDialog open dirty={draftChanged} scrollBody title={assigning ? "分配用途" : `配置${purposeLabel(editing.purpose)}`} confirmLabel="保存用途配置" busy={api.busy} confirmDisabled={!valid || !dirty} onClose={closeEditor}
      secondaryAction={<><DependencyRetry resource={resource} />{editing.source === "custom" && editing.connection_id ? <PrivateModelProbe api={api} connectionId={editing.connection_id} revision={data.connections.find(item => item.id === editing.connection_id)?.revision} model={editing.model_name ?? ""} purpose={editing.purpose} /> : null}</>}
      onConfirm={() => void api.change(async () => {
      const childKeys = new Set(childrenOf(editing.purpose).map(child => child.value));
      await api.call("/my/models/routes", "PUT", { routes: purposes.map(({value}) => {
        if (value === editing.purpose) return routePayload(editing, local);
        if (childKeys.has(value)) return routePayload({ ...emptyRoute(value, "inherit"), source: "inherit" }, local);
        return routePayload(savedRoute(value), local);
      }) });
      closeEditor(); resource.reload();
    })}><div className="settings-form-fields">{assigning ? <T2Label className="settings-field">用途<T2Select aria-label="分配用途" value={editing.purpose} options={purposes} disabled={api.busy} onValueChange={purpose => assignPurpose(assigning, purpose)} /></T2Label> : <T2Segment aria-label="模型来源" value={editing.source} options={[
        ...(parents[editing.purpose] ? [{ value: "inherit" as const, label: "随上级用途", disabled: api.busy }] : []),
        { value: "platform", label: "平台模型", disabled: api.busy },
        { value: "custom", label: "自定义", disabled: api.busy },
      ]} onValueChange={source => setEditing({ ...editing, source })} />}
      {editing.source !== "custom" ? (() => {
        const { effective, modelText, platform: previewPlatformRoute } = describeRoute(editing);
        const parentPurpose = parents[editing.purpose];
        const inheritedCustom = editing.source === "inherit" && effective.source === "custom";
        const inheritedConnection = inheritedCustom
          ? data.connections.find(item => item.id === effective.connection_id)?.name
          : undefined;
        const childList = childrenOf(editing.purpose);
        const currentSavedParent = savedRoute(editing.purpose);
        const explicitOverriddenLabels = childList
          .filter(child => personalChildDiffersFromParent({ parentSaved: currentSavedParent, childSaved: savedRoute(child.value) }))
          .map(child => child.label);
        const cascadeWarning = explicitOverriddenLabels.length > 0 ? (
          <p className="personal-route-cascade-note" role="note">
            保存此上级配置后，将重置已单独指定的 {explicitOverriddenLabels.length} 项子用途（{explicitOverriddenLabels.join("、")}）为「随{purposeLabel(editing.purpose)}」。
          </p>
        ) : null;
        return <div className="settings-field personal-route-preview-card">
          <span className="settings-caption">
            {inheritedCustom
              ? `沿用「${purposeLabel(parentPurpose ?? editing.purpose)}」的自定义配置`
              : editing.source === "inherit" && isPlatformChildOverridden(platformRoutes, editing.purpose, parents)
                ? `跟随平台套餐中「${purposeLabel(editing.purpose)}」的独立模型`
              : editing.source === "inherit"
                ? "沿用上级用途的当前模型"
                : platformPackage?.name ?? "平台模型"}
          </span>
          <strong>{modelText}</strong>
          {inheritedCustom ? (
            <div className="personal-route-pricing-row">
              <span>{supportsPlatformFallback(editing.purpose, local) && effective.fallback_to_platform ? "不扣平台 Credits · 备用转平台时按平台单价计费" : "不扣平台 Credits（使用自有连接）"}</span>
            </div>
          ) : previewPlatformRoute ? (
            <div className="personal-route-pricing-row">
              <span>{formatRoutePricing(previewPlatformRoute)}</span>
              {!isSearchApiRoute(previewPlatformRoute) ? (
                <CreditRulesTrigger
                  variant="icon"
                  label={`查看${purposeLabel(editing.purpose)}模型 Credit 计算方式`}
                  route={previewPlatformRoute}
                  cycleGrant={data.group?.credits_per_cycle ?? null}
                  scopeLabel={`${purposeLabel(editing.purpose)} · ${platformPackage?.name || "平台模型"}`}
                  quotaKind="configured"
                />
              ) : null}
            </div>
          ) : null}
          {cascadeWarning}
          <span className="settings-caption">
            {inheritedCustom
              ? `当前使用上级自定义模型${inheritedConnection ? `（${inheritedConnection}）` : ""}；如需单独指定其他模型或改回平台模型，可在上方切换来源。`
              : childList.length > 0 && explicitOverriddenLabels.length > 0
                ? `保存后将恢复「${purposeLabel(editing.purpose)}」及全部 ${childList.length} 个子用途跟随平台配置。`
              : childList.length > 0
                ? `保存后，此项下属全部 ${childList.length} 个子用途也会同步按此配置生效。`
                : "当前使用平台模型；如需使用自己的 API 密钥，可在上方切换到「自定义」。"}
          </span>
        </div>;
      })() : (() => {
        const childList = childrenOf(editing.purpose);
        const currentSavedParent = savedRoute(editing.purpose);
        const explicitOverriddenLabels = childList
          .filter(child => personalChildDiffersFromParent({ parentSaved: currentSavedParent, childSaved: savedRoute(child.value) }))
          .map(child => child.label);
        return <>
        {explicitOverriddenLabels.length > 0 ? (
          <p className="personal-route-cascade-note" role="note">
            保存此上级配置后，将重置已单独指定的 {explicitOverriddenLabels.length} 项子用途（{explicitOverriddenLabels.join("、")}）为「随{purposeLabel(editing.purpose)}」，其原有独立连接与付费备用选择也会一并清除。
          </p>
        ) : null}
        {assigning ? <div className="settings-field"><span className="settings-caption">供应商</span><strong>{data.connections.find(item => item.id === assigning.id)?.name ?? "原连接已删除或不可用"}</strong></div> : <T2Label className="settings-field">连接<T2Select missingValueLabel="原连接已删除或不可用" aria-label="模型连接" value={editing.connection_id ? String(editing.connection_id) : ""} options={data.connections.map(item => { const embeddingUnsupported = editing.purpose === "embedding" && item.protocol === "anthropic"; return { value: String(item.id), label: `${item.name}${!item.enabled ? " · 已停用" : !item.has_api_key ? " · 缺少密钥" : embeddingUnsupported ? " · Anthropic 不支持向量" : ""}`, disabled: !item.enabled || !item.has_api_key || embeddingUnsupported }; })} disabled={api.busy} onValueChange={value => setEditing({ ...editing, connection_id: Number(value) })} /></T2Label>}
        <PrivateModelPicker api={api} connectionId={editing.connection_id} revision={data.connections.find(item => item.id === editing.connection_id)?.revision} value={editing.model_name ?? ""} onChange={model_name => setEditing({ ...editing, model_name })} disabled={api.busy} id={`personal-${editing.purpose}-model`} />
        <ModelRouteFields custom hideModelInput nativeTextRoute={local && editing.purpose !== "image"} allowFallback={supportsPlatformFallback(editing.purpose, local)} fallbackModel={fallbackModelLabel} value={editing} prefix={`personal-${editing.purpose}`} disabled={api.busy} onChange={value => setEditing({ ...editing, ...value })} />
        {supportsPlatformFallback(editing.purpose, local) && editing.fallback_to_platform && fallbackRoute && !isSearchApiRoute(fallbackRoute) ? (
          <div className="personal-route-pricing-row">
            <span>转用平台备用时按 {formatRoutePricing(fallbackRoute)} 计费</span>
            <CreditRulesTrigger
              variant="icon"
              label="查看备用平台模型 Credit 计算方式"
              route={fallbackRoute}
              cycleGrant={data.group?.credits_per_cycle ?? null}
              scopeLabel={`平台备用 · ${platformPackage?.name || "平台模型"}`}
              quotaKind="configured"
            />
          </div>
        ) : null}
        {!data.connections.length && <T2Button variant="outline" onClick={() => setConnection("new")}>添加连接</T2Button>}
      </>;
      })()}
    </div></ThemedDialog>}
    {platformCatalogOpen && <ThemedDialog open scrollBody title="当前平台模型" cancelLabel={null} confirmLabel="关闭"
      onClose={() => setPlatformCatalogOpen(false)} onConfirm={() => setPlatformCatalogOpen(false)}
      secondaryAction={<><T2Button variant="ghost" disabled={api.busy || syncingCatalog} onClick={requestCatalogRefresh}>{syncingCatalog ? "同步中…" : "刷新同步"}</T2Button>{onOpenConnections ? <T2Button variant="outline" onClick={() => { setPlatformCatalogOpen(false); onOpenConnections(); }}>去管理我的连接</T2Button> : null}</>}>
      <div className="platform-package-overview">
        <div className="platform-package-meta">
          <div className="platform-package-meta-main">
            <strong>{platformPackage?.name || "平台套餐"}</strong>
            <span>{data.group?.name || "当前分组"}{platformPackage?.revision_id ? ` · 修订 #${platformPackage.revision_id}` : ""}</span>
          </div>
          <CreditRulesTrigger variant="button" label="Credit 计算方式" routes={platformRoutes} cycleGrant={data.group?.credits_per_cycle ?? null} scopeLabel={platformPackage?.name} quotaKind="configured" />
        </div>
        {refreshRequested ? <p role="status" className="settings-caption">{refreshStatusText}</p> : null}
        {catalogGroups.length > 0 ? (
          <ul className="platform-package-routes" aria-label="平台套餐包含的模型用途">
            {catalogGroups.map(group => (
              <ModelTrackDeck
                key={group.purpose}
                as="li"
                compact
                label={group.label}
                displayModel={group.displayModel}
                badgeText={group.customized ? `${group.customizedCount} 项与默认不同` : null}
                feeTooltip={renderRouteFeeTooltip({
                  rateText: group.displayPricingText || "暂未同步单价",
                  sourceText: group.purpose === "embedding" ? "全站统一" : "平台套餐",
                  flagText: group.parentRoute?.thinking ? "思考模式" : null,
                })}
                feeLabel={`查看${group.label}模型费用`}
                expanded={Boolean(catalogExpandedParents[group.purpose])}
                onToggleExpanded={group.children.length > 0 ? () => setCatalogExpandedParents(prev => ({ ...prev, [group.purpose]: !prev[group.purpose] })) : undefined}
                toggleAriaLabel={`${catalogExpandedParents[group.purpose] ? "收起" : "展开"}平台${group.label}子用途`}
                bayCaption={`展开查看「${group.label}」下各项子用途`}
                children={group.children.map(child => ({
                  id: child.purpose,
                  label: child.label,
                  modelText: child.modelText,
                  feeTooltip: renderRouteFeeTooltip({
                    rateText: child.pricingText || (child.route && isSearchApiRoute(child.route) ? "按搜索引擎 API 计费" : "暂未同步单价"),
                    sourceText: child.overridden
                      ? "套餐单独配置"
                      : child.explicit
                        ? "单独指定（同模型）"
                        : child.inheritsParent
                          ? `同${group.label}`
                          : "未沿用",
                    flagText: child.route?.thinking ? "思考" : null,
                  }),
                  feeLabel: `查看${child.label}模型费用`,
                  overridden: child.overridden,
                  parentAttr: group.purpose,
                }))}
              />
            ))}
          </ul>
        ) : hasKnownPlatformPackage ? (
          <p className="settings-caption">当前套餐暂未配置平台模型，可前往「我的连接」添加自定义供应商。</p>
        ) : (
          <p className="settings-caption">当前使用默认平台套餐，点击「刷新同步」可获取最新明细。</p>
        )}
      </div>
    </ThemedDialog>}
    {connection && <ConnectionEditor api={api} local={local} value={connection} onClose={() => setConnection(null)} onSaved={connectionSaved} />}
    <ThemedDialog open={Boolean(remove)} title="删除连接" description={remove?.name} destructiveConfirm confirmLabel="删除" busy={api.busy} onClose={() => setRemove(null)} onConfirm={() => void api.change(async () => { await api.call(`/my/models/connections/${remove!.id}`, "DELETE"); setRemove(null); resource.reload(); }, "已删除")} />
  </>;
}

function ConnectionEditor({ api, local = false, value, onClose, onSaved }: { api: SettingsApi; local?: boolean; value: PrivateConnection | "new"; onClose: () => void; onSaved: (saved: PrivateConnection) => void }) {
  const existing = value === "new" ? null : value;
  const initialProtocol: "openai" | "anthropic" = existing?.protocol === "anthropic" ? "anthropic" : "openai";
  const [name, setName] = useState(existing?.name ?? "");
  const [url, setUrl] = useState(existing?.base_url ?? "");
  const [protocol, setProtocol] = useState<"openai" | "anthropic">(initialProtocol);
  const [key, setKey] = useState("");
  const [enabled, setEnabled] = useState(existing?.enabled ?? true);
  const [clear, setClear] = useState(false);
  useEffect(() => {
    setProtocol(existing?.protocol === "anthropic" ? "anthropic" : "openai");
  }, [existing?.id, existing?.protocol]);
  const address = gatewayAddress(url);
  const endpoints = address ? requestEndpoints(address, protocol) : null;
  const changedUrl = Boolean(existing && address !== gatewayAddress(existing.base_url));
  const dirty = name !== (existing?.name ?? "") || url !== (existing?.base_url ?? "")
    || protocol !== initialProtocol
    || Boolean(key) || clear || enabled !== (existing?.enabled ?? true);
  return <ThemedDialog open scrollBody dirty={dirty} title={existing ? "编辑连接" : "添加连接"} confirmLabel="保存连接" busy={api.busy}
    confirmDisabled={!name.trim() || !address || (!existing && !key.trim()) || (changedUrl && !key.trim() && !clear)} onClose={onClose}
    onConfirm={() => void api.change(async () => {
      if (!address) return;
      const saved = await api.call<PrivateConnection>(
        `/my/models/connections${existing ? `/${existing.id}` : ""}`,
        existing ? "PATCH" : "POST",
        {
          name: name.trim(),
          base_url: address,
          enabled,
          ...(local || protocol !== initialProtocol ? { protocol } : {}),
          ...(clear ? { clear_api_key: true } : key ? { api_key: key } : {}),
        },
      );
      setKey("");
      onSaved(saved);
    })}>
    <div className="settings-form-fields">
      <T2Label className="settings-field" htmlFor="connection-name">名称<T2Input id="connection-name" value={name} disabled={api.busy} onChange={e => setName(e.target.value)} /></T2Label>
      <T2Label className="settings-field">协议类型<T2Select aria-label="协议类型" value={protocol} disabled={api.busy} options={[{ value: "openai", label: "OpenAI 兼容 (/chat/completions)" }, { value: "anthropic", label: "Anthropic Messages (/messages)" }]} onValueChange={next => setProtocol(next === "anthropic" ? "anthropic" : "openai")} /></T2Label>
      <T2Label className="settings-field" htmlFor="connection-url">API 基础地址<T2Input id="connection-url" type="url" value={url} disabled={api.busy} autoComplete="off" placeholder="https://example.com/v1" onChange={e => setUrl(e.target.value)} /></T2Label>
      {endpoints && <dl className="gateway-endpoints" aria-label="请求地址预览"><div><dt>聊天请求</dt><dd>{endpoints.chat}</dd></div><div><dt>模型目录</dt><dd>{endpoints.models}</dd></div><div><dt>向量请求</dt><dd>{endpoints.embedding}</dd></div></dl>}
      <T2Label className="settings-field" htmlFor="connection-key">API Key<T2Input id="connection-key" type="password" value={key} disabled={api.busy || clear} autoComplete="new-password" placeholder={existing?.has_api_key ? "留空保留现有密钥" : "填写密钥"} onChange={e => setKey(e.target.value)} /></T2Label>
      {changedUrl && <p className="settings-caption">更换地址需同时填写新密钥，或撤销现有密钥。</p>}
      <T2Label className="settings-inline-field"><span>启用连接</span><T2Checkbox checked={enabled} disabled={api.busy} onCheckedChange={setEnabled} /></T2Label>
      {existing?.has_api_key && <T2Label className="settings-inline-field"><span>撤销现有密钥</span><T2Checkbox checked={clear} disabled={api.busy} onCheckedChange={value => { setClear(value); if (value) setKey(""); }} /></T2Label>}
    </div>
  </ThemedDialog>;
}
