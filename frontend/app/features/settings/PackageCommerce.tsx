import { creditNumber, usageDate, usageTimezone } from "~/lib/usage-format";
import { DependencyRetry } from "./SettingsResourceState";
import { useAuthStore } from "~/stores/authStore";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { useEffect, useState } from "react";
import { T2Button } from "~/components/ui/t2-button";
import { T2Input } from "~/components/ui/t2-input";
import { T2Label } from "~/components/ui/t2-label";
import { SettingsDialog as ThemedDialog } from "./SettingsDialog";
import { useAccess } from "~/features/access/AccessProvider";
import { type UserGroup, type PackageRoute, type PersonalModels } from "~/lib/api/access";
import { CreditRulesTrigger } from "~/components/usage/CreditRulesDialog";
import { isSearchApiRoute } from "~/lib/credit-pricing";
import { useSettingsResource, type SettingsApi } from "./useSettingsApi";
import { buildPlatformCatalogGroups } from "./modelHierarchy";
import { ModelTrackDeck } from "./ModelTrackDeck";

type Offer = { id: number; name: string; group_id: number; group: UserGroup; duration_days: number; enabled: boolean; sort_order: number; routes: PackageRoute[] };
type Preview = { confirmation_token: string; mode: string; group_name: string; effective_at: string; expires_at: string; loses_remaining_time: boolean; replaces_permanent: boolean; previous?: UserGroup; pending_after?: { group_id: number; effective_at: string; expires_at: string } | null; already_redeemed?: boolean };
type RedemptionOutcome = { gateway_sync?: { state?: string } };
const date = (value: string) => {
  const user = useAuthStore.getState().user;
  return `${usageDate(value, usageTimezone(user), true)}（${usageTimezone(user)}）`;
};

const redemptionGuide = "升级立即生效；当前套餐续期，其他套餐按变更预览生效。";

function offerBadge(current: UserGroup | undefined, target: UserGroup) {
  if (!current) return "套餐权益";
  if (current.id === target.id) return "当前使用中";
  if (current.code === "base") return "可立即升级";
  if (current.commercial_tier == null || target.commercial_tier == null) return "档位尚未配置";
  if (target.commercial_tier > current.commercial_tier) return "可立即升级";
  if (!current.expires_at) return "长期权益不可预约";
  return current.pending ? "已有待生效套餐" : "到期后切换";
}

function OfferCard({ offer, current }: { offer: Offer; current?: UserGroup }) {
  const active = current?.id === offer.group.id;
  const [expandedParents, setExpandedParents] = useState<Record<string, boolean>>({});
  const groups = buildPlatformCatalogGroups(offer.routes);
  return <article className="package-card" data-current={active}>
    <header><div><h4>{offer.name}</h4><span>{offer.duration_days} 天</span></div>
      <span className="package-badge">{offerBadge(current, offer.group)}</span></header>
    {active && current.expires_at && <p className="settings-caption">当前套餐续期，从当前到期日顺延。</p>}
    <dl className="package-quota"><div><dt className="package-quota-label">每30天额度<CreditRulesTrigger variant="icon" label={`查看 ${offer.name} Credit 计算方式`} routes={offer.routes} cycleGrant={offer.group.credits_per_cycle} scopeLabel={offer.name} quotaKind="configured" showDollarRate /></dt><dd>{offer.group.credits_per_cycle == null ? "未配置" : creditNumber(offer.group.credits_per_cycle)}<small> credits</small></dd></div></dl>
    {groups.length > 0 && <ul className="package-models" aria-label="包含的模型用途">{groups.map(group => (
      <ModelTrackDeck
        key={group.purpose}
        as="li"
        compact
        label={group.label}
        displayModel={group.displayModel}
        badgeText={group.customized ? `${group.customizedCount} 项与默认不同` : null}
        feeTooltip={(
          <div>
            <p className="font-medium text-foreground">{group.displayPricingText || "暂未同步单价"}</p>
            {group.parentRoute?.thinking ? (
              <p className="mt-1 text-xs text-muted-foreground">能力：思考模式</p>
            ) : null}
          </div>
        )}
        feeLabel={`查看 ${offer.name} · ${group.label} 模型费用`}
        expanded={Boolean(expandedParents[group.purpose])}
        onToggleExpanded={group.children.length > 0 ? () => setExpandedParents(prev => ({ ...prev, [group.purpose]: !prev[group.purpose] })) : undefined}
        toggleAriaLabel={`${expandedParents[group.purpose] ? "收起" : "展开"}${group.label}子用途`}
        bayCaption="各子用途使用的平台模型"
        children={group.children.map(child => ({
          id: child.purpose,
          label: child.label,
          modelText: child.modelText,
          feeTooltip: (
            <div>
              <p className="font-medium text-foreground">{child.pricingText || (child.route && isSearchApiRoute(child.route) ? "按搜索引擎 API 计费" : "暂未同步单价")}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {child.overridden
                  ? "套餐单独配置"
                  : child.explicit
                    ? "单独指定（同模型）"
                    : child.inheritsParent
                      ? `同${group.label}`
                      : "未沿用"}
                {child.route?.thinking ? " · 思考" : ""}
              </p>
            </div>
          ),
          feeLabel: `查看 ${offer.name} · ${child.label} 模型费用`,
          overridden: child.overridden,
          parentAttr: group.purpose,
        }))}
      />
    ))}</ul>}
  </article>;
}

export function PackageActions({ api, group, platformPackage, onChanged }: { api: SettingsApi; group?: UserGroup; platformPackage?: PersonalModels["platform_package"] | null; onChanged: () => void }) {
  const access = useAccess();
  const current = group ?? access.snapshot?.group;
  const currentRev = (current as { package_revision_id?: number | null } | undefined)?.package_revision_id ?? null;
  const accessPkg = access.snapshot?.platform_package;
  const accessPkgMatches = Boolean(
    current && accessPkg
    && (current.package_id == null || accessPkg.id === current.package_id)
    && (currentRev == null || accessPkg.revision_id === currentRev),
  );
  const currentRoutes = current?.code === "local"
    ? []
    : platformPackage !== undefined
      ? (platformPackage?.routes ?? [])
      : accessPkgMatches
        ? (accessPkg?.routes ?? [])
        : [];
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const [dialog, setDialog] = useState<"offers" | "redeem" | null>(null);
  const [code, setCode] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  useEffect(() => { setDialog(null); setCode(""); setPreview(null); }, [sessionId]);
  const offers = useSettingsResource<{ items: Offer[] }>(api, dialog === "offers" ? "/my/package-offers" : null);
  const close = () => { setCode(""); setPreview(null); setDialog(null); };
  const changed = async () => { await access.refresh(); onChanged(); window.dispatchEvent(new Event("t2:package-changed")); close(); };
  return <>
    {access.can("packages.view") && <T2Button variant="outline" onClick={() => setDialog("offers")}>查看套餐</T2Button>}
    {access.can("packages.redeem") && <T2Button variant="outline" onClick={() => setDialog("redeem")}>兑换</T2Button>}
    <ThemedDialog open={dialog !== null} dirty={dialog === "redeem" && Boolean(code || preview)} title={dialog === "offers" ? "套餐详情" : "兑换套餐"}
      size={dialog === "offers" && (offers.data?.items.length ?? 0) > 1 ? "wide" : "default"}
      description={redemptionGuide} busy={api.busy}
      confirmLabel={dialog === "offers" ? (access.can("packages.redeem") ? "去兑换" : "关闭") : preview ? "确认兑换" : "预览变更"}
      cancelLabel={dialog === "offers" ? (access.can("packages.redeem") ? "关闭" : null) : "取消"}
      confirmDisabled={dialog === "redeem" && !code.trim()} onClose={close}
      secondaryAction={dialog === "offers" ? <DependencyRetry resource={offers} /> : dialog === "redeem" && preview && <T2Button variant="ghost" disabled={api.busy} onClick={() => setPreview(null)}>重新输入</T2Button>}
      onConfirm={() => {
        if (dialog === "offers") { if (access.can("packages.redeem")) setDialog("redeem"); else close(); return; }
        void api.change(async () => {
          if (!preview) {
            const result = await api.call<Preview>("/my/package-redemptions/preview", "POST", { code });
            if (result.already_redeemed) { await changed(); return; }
            setPreview(result);
          } else {
            try {
              const redeemed = await api.call<RedemptionOutcome>("/my/package-redemptions", "POST", { code, confirmation_token: preview.confirmation_token });
              await changed();
              api.notify(redeemed?.gateway_sync?.state && redeemed.gateway_sync.state !== "ready" ? "已兑换，网关权益同步中" : "已兑换");
            }
            catch (error) { setPreview(null); throw error; }
          }
        }, "");
      }}>
      {dialog === "offers" ? <div className="space-y-4">
        <section aria-labelledby="current-package-heading">
          <h3 id="current-package-heading" className="mb-2 font-semibold">当前权益</h3>
          {current ? <article className="package-card" data-current="true">
            <header><div><h4>{current.name}</h4></div>{access.snapshot?.gateway_sync?.state && access.snapshot.gateway_sync.state !== "ready" ? <span className="package-badge">{access.snapshot.gateway_sync.state === "syncing" ? "网关同步中" : "网关待同步"}</span> : null}</header>
            <dl className="package-quota">
              <div><dt className="package-quota-label">每周期额度<CreditRulesTrigger variant="icon" label="查看当前权益 Credit 计算方式" routes={currentRoutes} cycleGrant={current.credits_per_cycle} scopeLabel={current.name} quotaKind="configured" showDollarRate /></dt><dd>{current.credits_per_cycle == null ? "未配置" : <>{creditNumber(current.credits_per_cycle)} <small>credits</small></>}</dd></div>
              <div><dt>有效期</dt><dd>{current.expires_at ? <time dateTime={current.expires_at}>{date(current.expires_at)}</time> : "长期有效"}</dd></div>
            </dl>
          </article> : <p role="status">当前权益暂不可用</p>}
        </section>
        <section aria-labelledby="package-offers-heading">
          <h3 id="package-offers-heading" className="mb-2 font-semibold">可兑换套餐</h3>
          {offers.error ? <p role="status">{offers.error}</p> :
            !offers.data ? <p role="status">读取中…</p> :
            !offers.data.items.length ? <p>暂无可兑换套餐</p> :
            <div className="package-grid">{offers.data.items.map(offer => <OfferCard key={offer.id} offer={offer} current={current} />)}</div>}
        </section>
      </div> : !preview ? <T2Label className="settings-field">兑换码<T2Input value={code} autoComplete="off" spellCheck={false} onChange={event => setCode(event.target.value)} /></T2Label> : <div className="space-y-3"><strong>{preview.previous?.name} → {preview.group_name}</strong><p>{preview.mode === "renew" ? `续期至 ${date(preview.expires_at)}` : `${preview.mode === "scheduled" ? "到期后生效" : "立即生效"}：${date(preview.effective_at)} 至 ${date(preview.expires_at)}`}</p>{preview.mode === "renew" && <p>在当前到期时间后延长期限。</p>}{preview.loses_remaining_time && <p className="text-destructive">升级从兑换成功时重新计期，原套餐剩余时长不结转。{preview.replaces_permanent && "当前长期套餐将替换为有限期套餐。"}</p>}{preview.pending_after && <p className="settings-caption">已有预约顺延：{date(preview.pending_after.effective_at)} 至 {date(preview.pending_after.expires_at)}，完整时长保留。</p>}<p className="settings-caption">兑换码确认成功后不能再次使用。</p></div>}
    </ThemedDialog>
  </>;
}
