import { personalUsagePurposeLabel } from "~/features/settings/personalUsagePurpose";
import { useAuthStore } from "~/stores";
import { creditRatio, isZeroCredit, usageDate, usageTimezone } from "~/lib/usage-format";
import { useAccess } from "~/features/access/AccessProvider";
import { T2Button } from "~/components/ui/t2-button";
import { T2ContextPanel } from "~/components/ui/t2-context-panel";
import { SceneLink as Link } from "~/components/transition/SceneCut";
import { UsageExplanation } from "~/components/usage/UsageExplanation";
import { CreditsMeter, UsageDetails } from "~/components/usage/CreditsMeter";
import { AccountUsageHistory } from "~/features/settings/PersonalUsageSection";
import { creditNumber, type CreditCycle, type UsageOverviewData, type UsageTotals } from "~/features/settings/PersonalUsageOverview";
export type RecentCapabilityCall = { created_at: string; purpose: string; billing_source: string | null; status: string; usage_quality: string | null; credits: string | null; input_tokens: number | null; output_tokens: number | null; total_tokens: number | null };
export type CapabilityUsageData = { cycle: CreditCycle; scope: string; unattributed_calls: number; total: UsageTotals; nodes: { id: string; label: string; shared_with: string | null; usage: UsageTotals | null }[]; interest_usage?: UsageTotals | null; recall_usage?: UsageTotals | null; sharing_usage?: UsageTotals | null; other_usage?: UsageTotals | null; recent_calls?: RecentCapabilityCall[] };

export function NativeCapabilityUsage({ data, reading, error, onRefresh }: {
  data: UsageOverviewData | null; reading: boolean; error: string; onRefresh: () => void;
}) {
  const available = Boolean(data && data.account_usage_status !== "unavailable");
  const configuredPlatform = Boolean(available && data?.cycle.id !== "local" && data?.cycle.configured !== false);
  const routes = configuredPlatform ? (data?.platform_package === null ? [] : data?.platform_package?.routes) : [];
  const cycleGrant = configuredPlatform ? data?.cycle.grant : null;
  const expectedPackageId = configuredPlatform ? data?.group?.package_id : undefined;
  const expectedRevisionId = configuredPlatform ? (data?.group as { package_revision_id?: number | null } | undefined)?.package_revision_id : undefined;
  return <section aria-label="能力用量" className="capability-usage">
    <div className="role-credit-composition">
      <CreditsMeter title="账号" cycle={available && data ? data.cycle : undefined} usage={available && data ? data.usage : undefined} routes={routes}
        loading={reading} error={error || (data?.account_usage_status === "cached" ? "暂显示上次结果" : data && !available ? "平台用量暂不可用" : undefined)} />
      {data?.items.length ? <T2ContextPanel label={available ? "账号调用明细" : "本机自备模型调用"}><AccountUsageHistory items={data.items} /></T2ContextPanel> : null}
      <footer className="usage-tools">
        <T2Button size="sm" variant="ghost" disabled={reading} onClick={onRefresh}>刷新用量</T2Button>
        <UsageExplanation routes={routes} cycleGrant={cycleGrant} expectedPackageId={expectedPackageId} expectedRevisionId={expectedRevisionId} quotaKind="issued" />
      </footer>
    </div>
  </section>;
}

export function CapabilityUsage({ data, error, roleName, onRefresh }: { roleName?: string; data: CapabilityUsageData | null; onRefresh: () => void; error?: string; backendPath?: string }) {
  const access = useAccess();
  const cycleGrant = data ? (data.cycle.configured === false ? null : data.cycle.grant) : (access.snapshot?.group?.credits_per_cycle ?? null);
  return <section aria-label="能力用量" className="capability-usage"><div className="role-credit-composition">
    <RoleUsageDetails data={data} error={error} roleName={roleName} />
    <footer className="usage-tools">
      {error && <T2Button size="sm" variant="ghost" onClick={onRefresh}>重新读取用量</T2Button>}
      {access.canVisit("/settings?tab=usage") && <T2Button asChild size="sm" variant="ghost"><Link to="/settings?tab=usage">账号剩余额度 →</Link></T2Button>}
      {data && <T2ContextPanel label="角色用量明细"><UsageDetails usage={data.total} cycle={data.cycle} /></T2ContextPanel>}<UsageExplanation cycleGrant={cycleGrant} quotaKind="issued" />
    </footer>
  </div></section>;
}

function recentAmount(call: RecentCapabilityCall) {
  if (call.billing_source === "custom" || call.billing_source === "byok") return `输入 ${call.input_tokens ?? "未知"} / 输出 ${call.output_tokens ?? "未知"} tokens · 不扣平台额度`;
  if (call.credits == null) return `${["pending", "reserved", "started"].includes(call.status) ? "结算中" : "用量待确认"} · 不计作 0`;
  return `${creditNumber(call.credits)} credits${call.total_tokens == null ? " · tokens 未返回" : ` · ${call.total_tokens.toLocaleString("zh-CN")} tokens`}`;
}
export function RoleUsageDetails({ data, error, roleName = "角色" }: { roleName?: string; data: CapabilityUsageData | null; error?: string }) {
  const user = useAuthStore(state => state.user);
  const timezone = usageTimezone(user);
  if (!data) return <p role="status">{error || "正在读取用量…"}</p>;
  const rows = data.nodes.filter(node => !node.shared_with).map(node => ({ id: node.id, label: node.label, usage: node.usage }));
  if (data.recall_usage) rows.push({ id: "recall", label: "回顾往事", usage: data.recall_usage });
  if (data.sharing_usage) rows.push({ id: "sharing", label: "分享近况", usage: data.sharing_usage });
  if (data.other_usage) rows.push({ id: "other", label: "其他用途", usage: data.other_usage });
  const order: Record<string, number> = { life: 0, dialogue: 1, chat: 1, sharing: 2, recall: 3, memory: 4, other: 5 };
  rows.sort((left, right) => (order[left.id] ?? 5) - (order[right.id] ?? 5));
  return <>
    <header className="role-credit-heading"><strong>{roleName} · 本周期消费 · {usageDate(data.cycle.starts_at, timezone)}—{usageDate(data.cycle.ends_at, timezone)}</strong>{error && <small role="status" className="usage-read-status">未更新 · 暂显示上次结果</small>}</header>
    <div className="role-credit-total"><strong>{creditNumber(data.total.credits)}</strong><span>credits</span><small>{data.total.calls} 次调用</small></div>
    <div className="capability-usage-spread"><section><h2>消费构成</h2><div className="role-credit-rows" aria-label="当前角色功能构成">
      {rows.map(row => {
        const amount = row.usage?.credits;
        const ratioInfo = amount != null ? creditRatio(amount, data.total.credits) : null;
        const hasValidTotal = Boolean(ratioInfo && ratioInfo.label !== "未分配额度");
        const ratio = hasValidTotal ? Math.max(0, Math.min(100, ratioInfo!.value)) : 0;
        const ratioLabel = hasValidTotal ? ratioInfo!.label : "—";
        return <div className="role-credit-row" key={row.id}>
          <div className="role-credit-row-label"><strong>{row.label}</strong><span>{amount == null ? "无消费" : isZeroCredit(amount) ? row.usage?.unknown_calls ? "无已确认消费" : "无消费" : `${creditNumber(amount)} credits`}</span></div>
          <div className="role-credit-track" role="meter" aria-label={`${row.label}占当前角色已确认消费`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={ratio} aria-valuetext={amount == null ? "无消费" : hasValidTotal ? ratioLabel : "暂无已确认消费"}><span style={{ width: `${ratio}%` }} /></div>
          <div className="role-credit-breakdown"><span>{hasValidTotal ? ratioLabel : "—"}{Boolean(row.usage?.unknown_calls) && ` · 用量未返回 ${row.usage!.unknown_calls} 次`}{Boolean(row.usage?.pending_calls) && ` · 待结算 ${row.usage!.pending_calls} 次`}{Boolean(row.usage?.byok_calls) && ` · 自备模型 ${row.usage!.byok_calls} 次 / ${row.usage!.byok_tokens.toLocaleString("zh-CN")} tokens`}</span>
          {row.id === "life" && data.interest_usage && <span>含持续兴趣 {creditNumber(data.interest_usage.credits)} credits</span>}</div>
        </div>;
      })}
    </div><p className="role-credit-note">占比按当前角色本周期已确认消费计算；兴趣属于生活子项，不重复相加。{data.total.unknown_calls > 0 && `另有 ${data.total.unknown_calls} 次用量待确认。`}</p></section>
    <section className="capability-recent"><h2>最近调用</h2>{data.recent_calls?.length ? <ol>{data.recent_calls.map((call, index) => <li key={`${call.created_at}:${index}`}><time dateTime={call.created_at}>{usageDate(call.created_at, timezone, true)}</time><div><strong>{personalUsagePurposeLabel(call.purpose)} · {call.billing_source === "custom" || call.billing_source === "byok" ? "自备模型" : call.billing_source === "platform" ? "平台模型" : "来源待确认"}</strong><p>{recentAmount(call)}</p></div></li>)}</ol> : <p className="role-credit-note">本周期尚无调用记录。</p>}</section></div>
    {data.unattributed_calls > 0 && <p className="role-credit-note">账号另有 {data.unattributed_calls} 次共享调用未归属到具体角色。</p>}
  </>;
}
