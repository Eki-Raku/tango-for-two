import { useAuthStore } from "~/stores/authStore";
import { creditRatio, isZeroCredit, usageDate, usageTimezone } from "~/lib/usage-format";
import type { ReactNode } from "react";
import { CreditRulesTrigger } from "~/components/usage/CreditRulesDialog";
import type { PackageRoute } from "~/lib/api/access";
import { T2ContextPanel } from "~/components/ui/t2-context-panel";
import { creditNumber, type CreditCycle, type UsageTotals } from "~/features/settings/PersonalUsageOverview";

export function UsageDetails({ usage, cycle }: { usage: UsageTotals; cycle?: CreditCycle }) {
  const user = useAuthStore(state => state.user);
  const timezone = usageTimezone(user);
  const unreturnedTokens = usage.token_unknown_calls || 0;
  const noReturnedTokens = usage.calls > 0 && unreturnedTokens + (usage.pending_calls || 0) >= usage.calls;
  const customTokensConfirmed = usage.byok_tokens > 0 || (!unreturnedTokens && !usage.pending_calls);
  const pendingReconcile = usage.pending_reconcile_calls || 0;
  const hasUnattributed = Boolean(usage.unattributed_credits && !isZeroCredit(usage.unattributed_credits));
  return <>{cycle && <p className="settings-caption usage-cycle-range">本周期<br /><time dateTime={cycle.starts_at}>{usageDate(cycle.starts_at, timezone, true)}</time> — <time dateTime={cycle.ends_at}>{usageDate(cycle.ends_at, timezone, true)}</time><br />时区 {timezone}</p>}
    <dl className="usage-detail-facts">
      <div><dt>已消费</dt><dd>{creditNumber(usage.credits)} credits</dd></div>
      {hasUnattributed && <div><dt>周期汇总归账</dt><dd>{creditNumber(usage.unattributed_credits!)} credits</dd></div>}
      <div><dt>已返回 token 总数</dt><dd>{noReturnedTokens ? "用量未返回" : usage.measured_tokens.toLocaleString()}</dd></div>
      <div><dt>调用</dt><dd>{usage.calls.toLocaleString()} 次 · 处理中 {usage.pending_calls || 0} 次{pendingReconcile > 0 ? ` · 待入账 ${pendingReconcile} 次` : ""}{Boolean(unreturnedTokens) && <span className="usage-detail-note">{unreturnedTokens} 次未报告 token</span>}</dd></div>
      <div><dt>用量未返回 · 未扣费</dt><dd>{usage.unknown_calls} 次</dd></div>
      <div><dt>自定义模型</dt><dd>{usage.byok_calls} 次{usage.byok_calls > 0 && customTokensConfirmed && ` · 已返回 ${usage.byok_tokens.toLocaleString()} token`}</dd></div>
    </dl></>;
}

export function CreditsMeter({ title, cycle, usage, routes, loading, error, children }: { title: string; cycle?: CreditCycle; usage?: UsageTotals; routes?: readonly PackageRoute[]; loading?: boolean; error?: string; children?: ReactNode }) {
  const user = useAuthStore(state => state.user);
  const timezone = usageTimezone(user);
  const ratio = cycle && usage ? creditRatio(usage.credits, cycle.grant) : null;
  return <div className="credits-meter" aria-label={`${title}用量`} aria-busy={loading}>
    <div className="credits-meter-heading"><span className="credits-meter-title">本周期 · {title}<CreditRulesTrigger variant="icon" label={`查看 ${title} Credit 计算方式`} routes={routes} cycleGrant={cycle?.configured === false ? null : cycle?.grant} quotaKind="issued" />{cycle && usage && error && <small role="status" className="usage-read-status">未更新</small>}</span><span>{ratio ? ratio.label === "未分配额度" ? ratio.label : `占账号额度 ${ratio.label}` : ""}</span></div>
    {!cycle || !usage ? <div className="credits-meter-pending" role="status">{error || "正在读取用量…"}</div> : <>
      <div className="credits-meter-value">{creditNumber(usage.credits)} <small>credits</small></div>
      <div className="credits-meter-scale" aria-hidden="true"><span style={{ width: `${Math.min(100, Math.max(0, ratio?.value || 0))}%` }} /></div>
      <div className="credits-meter-footer"><span>{usageDate(cycle.starts_at, timezone)}—{usageDate(cycle.ends_at, timezone)}</span><T2ContextPanel label="明细" title={`${title} · 本周期用量`}><UsageDetails usage={usage} cycle={cycle} />{children}</T2ContextPanel></div>
    </>}
  </div>;
}
