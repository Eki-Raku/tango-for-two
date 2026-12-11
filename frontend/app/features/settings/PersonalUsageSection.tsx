import { useAuthStore } from "~/stores/authStore";
import { isZeroCredit, usageDate, usageTimezone } from "~/lib/usage-format";
import { useEffect } from "react";
import { PackageActions } from "./PackageCommerce";
import { SceneReady } from "~/components/transition/SceneCut";
import { T2Button } from "~/components/ui/t2-button";
import { UsageExplanation } from "~/components/usage/UsageExplanation";
import { UsageDetails } from "~/components/usage/CreditsMeter";
import { T2ContextPanel } from "~/components/ui/t2-context-panel";
import { PersonalUsageOverview, type UsageOverviewData, creditNumber } from "./PersonalUsageOverview";
import { personalUsagePurposeLabel } from "./personalUsagePurpose";
import { useSettingsApi, useSettingsResource, type SettingsNotice } from "./useSettingsApi";

export function PersonalUsageSection({ backendPath, onNotice }: { backendPath: string; sessionId: string; onNotice: SettingsNotice }) {
  const api = useSettingsApi(backendPath, onNotice);
  const resource = useSettingsResource<UsageOverviewData>(api, "/personal-usage");
  const { data: summary, reload } = resource;
  const cycleEndsAt = summary?.cycle.id === "local" ? undefined : summary?.cycle.ends_at;
  const user = useAuthStore(state => state.user);
  const timezone = usageTimezone(user);
  useEffect(() => {
    const focused = () => { if (document.visibilityState === "visible") reload(); };
    document.addEventListener("visibilitychange", focused);
    return () => document.removeEventListener("visibilitychange", focused);
  }, [reload]);
  useEffect(() => {
    if (!cycleEndsAt) return;
    const deadline = Date.parse(cycleEndsAt) + 100;
    if (!Number.isFinite(deadline)) return;
    const maxDelay = 2_147_483_647;
    const refreshAtDeadline = () => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        reload();
        return;
      }
      timer = setTimeout(refreshAtDeadline, Math.min(maxDelay, remaining));
    };
    let timer = setTimeout(refreshAtDeadline, Math.min(maxDelay, Math.max(1_000, deadline - Date.now())));
    return () => clearTimeout(timer);
  }, [cycleEndsAt, reload]);
  return <div className="settings-budget"><SceneReady state={summary ? "ready" : resource.error ? "error" : "pending"} />
    <header className="credit-account-header">
      <div><strong>{summary?.group.name || "账号额度"}</strong>{summary && !resource.verified && !resource.loading && <small role="status" className="usage-read-status">未更新</small>}{summary && <p className="settings-caption credit-account-period"><span>本周期</span><time dateTime={summary.cycle.starts_at}>{usageDate(summary.cycle.starts_at, timezone)}</time><span aria-hidden="true">—</span><time dateTime={summary.cycle.ends_at}>{usageDate(summary.cycle.ends_at, timezone)}</time></p>}</div>
      <div className="credit-account-package-tools"><PackageActions api={api} group={summary?.group} platformPackage={summary?.platform_package} onChanged={resource.reload} /></div>
    </header>
    {!summary ? <p role="status">{resource.error || "读取中…"}</p> : <PersonalUsageOverview data={summary} />}
    <footer className="credit-account-footer">
      {summary && <T2ContextPanel label="本周期账号明细"><UsageDetails usage={summary.usage} cycle={summary.cycle} /><AccountUsageHistory items={summary.items} /></T2ContextPanel>}
      <UsageExplanation
        routes={summary?.cycle.id !== "local" && summary?.cycle.configured !== false && summary?.account_usage_status !== "unavailable" ? (summary?.platform_package === null ? [] : summary?.platform_package?.routes) : []}
        cycleGrant={summary?.cycle.id !== "local" && summary?.cycle.configured !== false && summary?.account_usage_status !== "unavailable" ? summary?.cycle.grant : null}
        expectedPackageId={summary?.group?.package_id}
        expectedRevisionId={(summary?.group as { package_revision_id?: number | null } | undefined)?.package_revision_id}
        quotaKind="issued"
        showDollarRate
      /><T2Button variant="ghost" size="sm" disabled={resource.loading} onClick={resource.reload}>{resource.loading ? "读取中…" : "刷新用量"}</T2Button>
    </footer>
  </div>;
}


export function AccountUsageHistory({ items }: { items: UsageOverviewData["items"] }) {
  return <div className="budget-history"><table>
    <thead><tr><th scope="col">用途</th><th scope="col">来源</th><th scope="col">消费 credits</th><th scope="col">调用</th><th scope="col">处理中</th><th scope="col">用量未返回</th></tr></thead>
    <tbody>{items.map((item, index) => <tr key={index}>
      <td data-label="用途">{personalUsagePurposeLabel(item.purpose)}</td>
      <td className="usage-history-source" data-label="来源">{item.billing_source === "custom" ? "自定义模型" : "平台"}{Boolean(item.fallback_calls) && <small className="settings-caption usage-fallback-note">自定义异常后使用平台 · <span className="whitespace-nowrap">{item.fallback_calls} 次</span> · <span className="whitespace-nowrap">{creditNumber(item.fallback_credits || "0")} credits</span></small>}</td>
      <td data-label="消费 credits">{item.unknown_calls === item.calls && isZeroCredit(item.credits) ? "用量未返回" : creditNumber(item.credits)}</td>
      <td data-label="调用">{item.calls}</td>
      <td data-label="处理中">{item.pending_calls || 0}</td>
      <td data-label="用量未返回">{item.unknown_calls}</td>
    </tr>)}</tbody>
  </table></div>;
}
