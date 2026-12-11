import type { PersonalModels, UserGroup } from "~/lib/api/access";
import { CassetteDeckMeter } from "~/components/usage/CassetteDeckMeter";
import { CreditRulesTrigger } from "~/components/usage/CreditRulesDialog";
export type CreditBalanceState = "observed" | "stale" | "syncing" | "unavailable" | "suspended";
export type CreditCycle = {
  id: string;
  configured?: boolean;
  starts_at: string;
  ends_at: string;
  grant: string;
  settled: string;
  ledger_remaining?: string;
  available: string | null;
  balance_as_of?: string | null;
  balance_state?: CreditBalanceState;
  reserved?: string;
};
export type UsageTotals = {
  calls: number;
  credits: string;
  reserved?: string;
  pending_reconcile_calls?: number;
  unattributed_credits?: string;
  measured_tokens: number;
  unknown_calls: number;
  pending_calls?: number;
  token_unknown_calls?: number;
  byok_calls: number;
  byok_tokens: number;
};
export type UsageOverviewData = { cycle: CreditCycle; role_id?: number | null; scope: string; group: UserGroup; platform_package?: PersonalModels["platform_package"] | null; usage: UsageTotals; account_usage_status?: "fresh" | "cached" | "unavailable"; unattributed_calls: number; items: (UsageTotals & { role_id: number | null; purpose: string; billing_source: string; fallback_calls?: number; fallback_credits?: string })[] };
export { creditNumber } from "~/lib/usage-format";
import { creditNumber, creditRatio, exactCreditNumber, isZeroCredit } from "~/lib/usage-format";

const BALANCE_STATE_LABELS: Record<CreditBalanceState, string> = {
  observed: "实时可用",
  stale: "缓存快照",
  syncing: "同步中",
  unavailable: "暂不可用",
  suspended: "已停用",
};

export function PersonalUsageOverview({ data }: { data: UsageOverviewData; canEdit?: boolean }) {
  const { cycle, platform_package, group, account_usage_status, usage } = data;
  const availableText = cycle.available != null ? creditNumber(cycle.available) : null;
  const unavailableLabel = BALANCE_STATE_LABELS[cycle.balance_state ?? "unavailable"] ?? "暂不可用";
  const heroText = availableText ?? unavailableLabel;
  const ratio = creditRatio(cycle.settled, cycle.grant);
  const configuredPlatform = cycle.id !== "local" && cycle.configured !== false && account_usage_status !== "unavailable";
  const pricingRoutes = !configuredPlatform
    ? []
    : platform_package === null
      ? []
      : platform_package?.routes;
  const pricingGrant = configuredPlatform ? cycle.grant : null;
  const expectedPackageId = group?.package_id ?? null;
  const expectedRevisionId = (group as { package_revision_id?: number | null } | undefined)?.package_revision_id ?? null;
  const pendingCount = (usage?.pending_calls ?? 0) + (usage?.pending_reconcile_calls ?? 0);
  const showLedgerRef = availableText === null && cycle.ledger_remaining != null;
  const hasUnattributed = Boolean(usage?.unattributed_credits && !isZeroCredit(usage.unattributed_credits));
  const settledDisplay = creditNumber(cycle.settled);
  const settledExact = exactCreditNumber(cycle.settled);
  const hasExactDiff = configuredPlatform && settledDisplay !== settledExact;

  return <div className="credit-account-overview">
    <div className="credit-account-balance">
      <span className="credit-account-label">可用 credits<CreditRulesTrigger variant="icon" routes={pricingRoutes} cycleGrant={pricingGrant} expectedPackageId={expectedPackageId} expectedRevisionId={expectedRevisionId} quotaKind="issued" showDollarRate /></span>
      <strong style={availableText ? { fontSize: `clamp(1rem, ${160 / heroText.length}cqi, var(--account-credit-size))` } : { fontSize: "var(--account-credit-size)" }}>{heroText}</strong>
      <p className="settings-caption credit-cycle-quota-line">
        {cycle.configured === false ? "本周期未配置平台额度" : <>本周期额度 <span>{creditNumber(cycle.grant)} credits</span><CreditRulesTrigger variant="icon" label="查看本周期额度计算说明" routes={pricingRoutes} cycleGrant={pricingGrant} expectedPackageId={expectedPackageId} expectedRevisionId={expectedRevisionId} quotaKind="issued" showDollarRate /></>}
        {availableText !== null && cycle.balance_state === "stale" ? " · 网关余额快照" : ""}
      </p>
    </div>
    <dl className="credit-account-ledger">
      <div>
        <dt>已消费</dt>
        <dd>
          {hasExactDiff ? (
            <details className="credit-consumption-detail">
              <summary>
                <span className="credit-consumption-main">{settledDisplay} <small>credits</small></span>
                <span className="credit-consumption-detail-trigger">精确金额</span>
              </summary>
              <div className="credit-consumption-exact-panel">
                <p className="credit-consumption-exact-value">{settledExact} <small>credits</small></p>
                <p className="settings-caption">汇总保留两位小数截断，此处显示本周期实际入账金额。</p>
              </div>
            </details>
          ) : <>{settledDisplay} <small>credits</small></>}
        </dd>
      </div>
      {showLedgerRef ? (
        <div><dt>账本参考余量</dt><dd>{creditNumber(cycle.ledger_remaining!)} <small>credits</small></dd></div>
      ) : (
        <div><dt>待入账与处理中</dt><dd>{pendingCount} <small>次</small></dd></div>
      )}
    </dl>
    <CassetteDeckMeter
      ratioValue={ratio.value}
      ratioLabel={ratio.label}
      unattributedNote={hasUnattributed ? `含周期汇总归账 ${creditNumber(usage!.unattributed_credits!)} credits` : null}
    />
  </div>;
}
