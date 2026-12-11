import { optionalCapabilityPaths, useCapabilitySetting, type CapabilitySettingProps } from "./useCapabilitySetting";
import { SceneReady } from "~/components/transition/SceneCut";
import { T2Toast } from "~/components/ui/t2-toast";
import { T2ContextPanel } from "~/components/ui/t2-context-panel";
import { CreditsMeter } from "~/components/usage/CreditsMeter";
import type { CreditCycle, UsageTotals } from "~/features/settings/PersonalUsageOverview";
import { T2Button } from "~/components/ui/t2-button";
import { T2Checkbox } from "~/components/ui/t2-checkbox";

type Review = { stage: string; learned: string; remaining: string; next_reason: string; decision: string };
type Project = { end_reason?: "complete" | "abandon" | null; title: string; active: boolean; paused: boolean; candidate: boolean; needs_revision: boolean;
  project: { goal: string; basis: string; success_criteria: string } | null;
  results: { seq: number; title: string; summary: string; date: string; time: string; outcome: string; corrected: boolean; review: Review | null }[];
  current_step: { title: string; plan_date: string; status: string; failure_kind: string | null } | null };
type State = { enabled: boolean; lineage_id: string; revision?: string | number; projects: Project[]; waiting_for_activity: boolean;
  life: { reason: string; last_outcome: { state: string } | null }; date: string; timezone: string;
  interest_usage?: UsageTotals & { cycle: CreditCycle };
  usage?: UsageTotals };
const decision: Record<string, string> = { continue: "继续推进", adjust: "调整方向", complete: "已完成", abandon: "不再继续" };

export function InterestProjectPanel(props: CapabilitySettingProps<State> & { pageError?: string }) {
  const { workspace = false } = props;
  const { state, reading, busy, error, reload, switchProps, toast } = useCapabilitySetting(
    optionalCapabilityPaths.interest, "兴趣项目读取超时，请刷新重试", { ...props, recoverWorld: true },
  );
  const failure = state?.life.last_outcome?.state;
  return <section className="space-y-3" aria-label="持续兴趣项目">
    <SceneReady state={state ? "ready" : error ? "error" : "pending"} />
    <div className="capability-toggle"><div><strong>功能开关</strong><p>围绕持续目标整理阶段成果，随经历调整方向。</p></div>
      <T2Checkbox variant="switch" aria-label="启用持续兴趣项目" {...switchProps} />
    </div>
    {(!state || !state.enabled) && <p role="status" className="text-xs text-muted-foreground">{!state ? (error ? "暂时无法读取兴趣项目" : "正在读取兴趣项目…") : "兴趣项目暂停，日常生活继续"}</p>}
    {state?.enabled && (failure === "model_failed" || failure === "budget_paused" || state.life.reason === "budget_paused") && <p role="status" className="text-sm text-muted-foreground">{failure === "model_failed" ? "上次生活处理失败，稍后重试；已有成果保留。" : "生活推进因账号Credits额度暂停，项目等待恢复。"}</p>}
    {state?.enabled && state.life.reason === "daily_generation_limit" && <p className="text-xs text-muted-foreground">等待下一次日常活动。</p>}
    {state?.waiting_for_activity && state.enabled && !state.projects.some(item => item.paused) && state.life.reason !== "daily_generation_limit" && <p className="text-xs text-muted-foreground">接下来的日常活动中，TA 会考虑是否继续深入。</p>}
    {state && !state.projects.length && <p className="text-xs text-muted-foreground">暂无兴趣项目</p>}
    {(state?.interest_usage || !state) && <CreditsMeter title="兴趣" cycle={state?.interest_usage?.cycle} usage={state?.interest_usage} loading={reading} error={error}><p>兴趣消费已包含在生活分类中，不重复计入角色合计。</p></CreditsMeter>}
    {state && state.projects.length >= 3 && <p className="text-xs text-muted-foreground">仅展示最近 3 个项目，暂停项目优先。</p>}
    {state?.projects.map((item, index) => <article key={index} className="space-y-2 border-t border-border/40 pt-3">
      <h3 className="text-sm font-medium">{item.title} · {item.active || item.candidate ? (!state.enabled ? "暂停扩展" : item.paused ? "将在下次生活推进时恢复" : item.candidate ? "计划中，尚未开始" : "推进中") : item.end_reason ? decision[item.end_reason] : "已结束"}</h3>
      {item.needs_revision && item.results.length > 0 && <p className="text-xs text-muted-foreground">相关记忆已更正，目标依据待重新核对。</p>}
      {item.project && <div className="space-y-1 text-xs leading-6"><p>当前目标：{item.project.goal}</p><T2ContextPanel label="项目目标与依据"><dl><dt className="font-medium">依据</dt><dd>{item.project.basis}</dd><dt className="mt-4 font-medium">完成条件</dt><dd>{item.project.success_criteria}</dd></dl></T2ContextPanel></div>}
      {item.current_step && <p className="text-xs leading-6">计划 · {item.current_step.plan_date} · {item.current_step.title}{!state.enabled ? "（暂停）" : item.current_step.failure_kind ? "（上次未完成，等待重试）" : "（尚未完成）"}</p>}
      {item.results.length ? <T2ContextPanel label={item.results.length >= 6 ? "阶段成果 · 显示最近 6 条" : `阶段成果 · ${item.results.length} 条记录`}>
        <ol className="mt-2 space-y-3">{[...item.results].reverse().map(result => <li key={result.seq} className="space-y-1 text-xs leading-6">
          <p className="font-medium">{result.date} {result.time} · {result.title}{result.corrected ? "（已纠正）" : result.outcome === "blocked" ? "（实际受阻）" : ""}</p>
          <p>{result.summary}</p>
          {result.review && <><p>{decision[result.review.decision]} · {result.review.learned}</p>
            {result.review.remaining && <p>仍未解决：{result.review.remaining}</p>}
            {result.review.next_reason && <p>下一步：{result.review.next_reason}</p>}</>}
        </li>)}</ol>
      </T2ContextPanel> : <p className="text-xs text-muted-foreground">{item.needs_revision ? "目前没有可展示的阶段成果，目标依据待重新核对。" : "暂无已提交的阶段成果。"}</p>}
    </article>)}
    <div className="capability-panel-actions"><T2ContextPanel label="使用说明"><dl className="space-y-4"><div><dt className="font-medium">活动与额度</dt><dd className="text-muted-foreground">与日常生活共用活动次数和账号Credits额度，每次最多推进一个项目。</dd></div><div><dt className="font-medium">关闭后</dt><dd className="text-muted-foreground">保留成果，暂停未开始的兴趣步骤。已发出的请求仍可能产生费用并保存实际结果。</dd></div><div><dt className="font-medium">日常生活继续</dt><dd className="text-muted-foreground">重新开启后，下次生活推进优先恢复原兴趣，普通活动保留进度。</dd></div></dl></T2ContextPanel>
    {!workspace && <T2Button variant="secondary" disabled={busy || reading} aria-busy={reading} onClick={reload}>刷新兴趣项目</T2Button>}</div>
    <T2Toast {...toast} tone={error ? "error" : "info"} durationMs={0} />
  </section>;
}
