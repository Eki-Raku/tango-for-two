import { useEffect, useRef, useState } from "react";
import { request } from "~/lib/api/core";
import { errorUserMessage } from "~/lib/api-error";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";
import { readWithinDeadline } from "~/lib/read-within-deadline";
import { T2ContextPanel } from "~/components/ui/t2-context-panel";
import { formatCreditAscii, scaleDecimalAscii } from "~/lib/credit-pricing";
import { creditNumber, percentNumber } from "~/lib/usage-format";
import { T2Toast } from "~/components/ui/t2-toast";
import { T2Button } from "~/components/ui/t2-button";

export type EstimateReadStatus = "loading" | "ready" | "failed";
type Range = { low: string; high: string };
export type Estimate = { state: string; source: string; method: string; sample_count: number; excluded_requests?: number;
  credits: Range | null; tokens: Range | null; cycle_percent: Range | null; unit: string;
  pricing?: { unit: string; input_rate?: string; output_rate?: string; unit_rate?: string };
  model?: string; billing_source?: string; tokenizer?: string; missing: string[]; included_in?: string;
  thirty_days?: Estimate; daily_opportunities?: number; tiers?: Record<string, Estimate>; platform_fallback?: boolean };
type CostData = { role_id: number; lineage_id: string; cycle: { grant: string | null }; saved: { intensity: string; interest: boolean };
  nodes: Record<string, Estimate>; basis: string; notes: string[] };
const format = (value: string, digits = 1) => Number(value).toLocaleString("zh-CN", { maximumFractionDigits: digits });
const range = (value: Range, digits?: number) => `${digits === undefined ? creditNumber(value.low) : format(value.low, digits)}–${digits === undefined ? creditNumber(value.high) : format(value.high, digits)}`;
export const percentRange = (value: Range) => {
  const low = percentNumber(value.low), high = percentNumber(value.high);
  return low === high ? `${low}%` : `${low}–${high}%`;
};

function tokenMillionPricingText(inputRate?: string, outputRate?: string): string {
  const in1m = inputRate ? scaleDecimalAscii(inputRate, 6) : null;
  const out1m = outputRate ? scaleDecimalAscii(outputRate, 6) : null;
  if (!in1m || !out1m) return "当前模型价格未同步，暂时无法估算费用。";
  return `每 1M Tokens 输入 ${formatCreditAscii(in1m)} / 输出 ${formatCreditAscii(out1m)} Credits。`;
}

/** 只读取当前详情的保存配置；切换后不复用上一角色/节点的数值。 */
export function CapabilityCostPreview({ roleId, backendPath, node, revision, onEstimate, onEstimateStatus }: { roleId: number; backendPath?: string; node: string; revision: number; onEstimate?: (estimate: Estimate | null) => void; onEstimateStatus?: (status: EstimateReadStatus) => void }) {
  const [data, setData] = useState<CostData | null>(null);
  const [error, setError] = useState("");
  const [dismissedError, setDismissedError] = useState("");
  const [reading, setReading] = useState(true);
  const [retry, setRetry] = useState(0);
  const captureOwner = useUiRequestOwner(roleId, backendPath);
  const resultRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const ticket = { controller: new AbortController(), timedOut: false };
    const isCurrent = captureOwner();
    let cancelled = false;
    setReading(true); setError(""); setDismissedError(""); onEstimate?.(null); onEstimateStatus?.("loading");
    void readWithinDeadline(ticket, () => request<CostData>(`/proactive/cost-estimate?role_id=${roleId}`,
      { backendPath, signal: ticket.controller.signal }), "消耗参考读取超时")
      .then(value => { if (!ticket.controller.signal.aborted && isCurrent()) { setData(value); onEstimate?.(value.nodes[node] ?? null); onEstimateStatus?.("ready"); } })
      .catch(reason => { if (!cancelled && isCurrent()) { setError(errorUserMessage(reason)); onEstimateStatus?.("failed"); } })
      .finally(() => { if (!cancelled && isCurrent()) setReading(false); });
    return () => { cancelled = true; ticket.controller.abort(); };
  }, [roleId, backendPath, node, revision, retry, captureOwner, onEstimate, onEstimateStatus]);
  useEffect(() => {
    const el = resultRef.current;
    if (!data || reading || error || !el) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || typeof el.animate !== "function") {
      return;
    }
    const animation = el.animate([{ opacity: 0.45 }, { opacity: 1 }], { duration: 140, easing: "ease-out" });
    return () => animation.cancel();
  }, [data, reading, error]);
  const estimate = data?.nodes?.[node];
  const enabled = estimate?.state === "enabled";
  const missingLocalCost = Boolean(estimate?.missing.includes("native_cost_data_unavailable"));
  const stateLabel = estimate?.state === "waiting_permission" ? "等待允许主动联系" : "未启用";
  const amount = reading ? "正在读取…" : error ? "暂时无法估算" : !enabled ? stateLabel
    : estimate?.credits ? `${range(estimate.credits)} credits${estimate.unit === "day" ? " / 日" : " / 次"}`
    : missingLocalCost ? estimate?.billing_source === "custom" ? "自备模型 · 用量待积累" : "本机暂无可用报价"
    : estimate?.billing_source === "custom" ? "自备模型 · 仅估 tokens" : estimate?.missing.includes("current_route_unavailable") ? "当前模型不可用" : "当前价格不可用";
  return <section className="capability-cost" data-compact={node === "life"} aria-label="消耗参考" aria-busy={reading}>
    <div className="capability-cost-caption"><span>消耗参考{node === "life" ? " · 每日机会用满时" : node === "interest" ? " · 已含于生活" : node === "sharing" ? " · 每次分享" : " · 每次触发"}</span>
      <div className="capability-cost-tools">{error && <T2Button size="sm" variant="ghost" disabled={reading} onClick={() => setRetry(value => value + 1)}>重试</T2Button>}<T2ContextPanel label={estimate?.source === "history" ? `近${estimate.sample_count}次 · 依据` : estimate?.source === "baseline" ? "基准 · 依据" : "依据"} title="消耗参考的计算依据">
        <dl className="capability-cost-basis">
          <div><dt>模型</dt><dd>{estimate?.model || (estimate?.billing_source === "platform" ? "账号平台模型" : "当前模型不可用")}</dd></div>
          <div><dt>依据</dt><dd>{estimate?.source === "history" ? `本周期 ${estimate.sample_count} 次完整请求 · 中间50%` : estimate?.source === "baseline" ? `基准样例 · 有效历史 ${estimate.sample_count} 次` : missingLocalCost ? data?.basis : "暂无可用估算"}</dd></div>
          <div><dt>场景</dt><dd>{node === "life" || node === "interest" ? <>{estimate?.daily_opportunities} 次/日机会用满{data?.saved.interest && "，全部用于兴趣；已含于生活"}。</> : node === "sharing" ? "每次分享，不假定每日频次。" : "每次触发回顾，不假定每日频次。"}</dd></div>
          <div><dt>价格与额度</dt><dd>{estimate?.billing_source === "custom" ? estimate.platform_fallback ? "自备模型按供应商计量。启用平台备用时，备用调用使用账号额度。" : "自备模型按供应商计量。" : <>
            {estimate?.pricing ? estimate.pricing.unit === "token" ? tokenMillionPricingText(estimate.pricing.input_rate, estimate.pricing.output_rate) : `每请求 ${creditNumber(estimate.pricing.unit_rate!)} credits。` : estimate?.missing.includes("current_route_unavailable") ? "请在模型设置中检查当前模型配置。" : missingLocalCost ? "平台按实际调用结算，详情见账号用量。" : "当前模型价格未同步，暂时无法估算费用。"}
            {data?.cycle.grant && <>占比按本周期共发放的 {creditNumber(data.cycle.grant)} credits 计算。</>}
          </>}</dd></div>
          {estimate?.thirty_days?.credits && <div><dt>同配置30天</dt><dd>{range(estimate.thirty_days.credits)} credits{estimate.thirty_days.cycle_percent && ` · 占周期额度 ${percentRange(estimate.thirty_days.cycle_percent)}`}。</dd></div>}
        </dl>
        {estimate?.source === "baseline" && <details className="capability-cost-calculation"><summary>计算细节</summary><p>{data?.basis}</p><p>分词：{estimate.tokenizer === "estimate" ? "UTF-8字节保守估计" : `${estimate.tokenizer || "未知"}模型画像分词估计`}；样例范围不是实际硬上限。</p></details>}
      </T2ContextPanel></div>
    </div>
    <div ref={resultRef} className="capability-cost-result" aria-live="polite" aria-atomic="true">
      <strong>{amount}</strong>
      <small>{reading ? "读取已保存配置" : error ? "配置保持不变" : !enabled ? "开启后按对应操作提供参考" : <>
        {estimate?.tokens ? `${range(estimate.tokens, 0)} tokens` : "token数据不可用"}
        {estimate?.cycle_percent ? ` · 占周期额度 ${percentRange(estimate.cycle_percent)}` : " · 无平台额度占比"}
      </>}</small>
    </div>
    <T2Toast message={error !== dismissedError ? error : ""} tone="error" durationMs={0} onDismiss={() => setDismissedError(error)} />
  </section>;
}
