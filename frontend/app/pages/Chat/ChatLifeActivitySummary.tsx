import { Check, ChevronDown, ListTodo, Pause, ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import type { CompanionLifeSnapshot } from "~/lib/api/character";

type LifeActivity = NonNullable<CompanionLifeSnapshot["life_activity"]>;
const labels = { daily_life: "日常生活", interest_candidate: "兴趣计划", interest_project: "兴趣项目" };

function ActivityDetail({ label, text, date, icon }: { label: string; text: string; date?: string; icon: ReactNode }) {
  return <details className="life-detail">
    <summary><span className="life-detail-icon">{icon}</span><span className="life-detail-body">
      <span className="life-detail-label">{label}{date ? <time>{date}</time> : null}</span>
      <span className="life-detail-copy">{text}</span>
    </span><ChevronDown className="life-detail-chevron" aria-hidden="true" /></summary>
  </details>;
}

export function ChatLifeActivitySummary({ activity, isCurrent }: { activity: LifeActivity; isCurrent: boolean }) {
  const kind = activity.activity_kind;
  const label = kind && labels[kind] ? labels[kind] : "活动";
  const interest = kind === "interest_candidate" || kind === "interest_project";
  const paused = interest && activity.interest_enabled === false;
  const step = activity.current_step;
  const result = activity.latest_result;
  const stepLabel = step?.status === "claimed" ? "步骤处理中" : paused ? "未开始步骤已暂停" : "待开始步骤";
  return <section className="life-activity" aria-label={label}>
    <header><span>{label}</span>{interest && typeof activity.interest_enabled === "boolean" ?
      <details className="life-preference"><summary>{!isCurrent ? "设置待确认" : paused ? "已暂停" : "已开启"}<ChevronDown aria-hidden="true" /></summary>
        <p>{isCurrent ? "" : "上次读取时，"}{paused ? "持续兴趣已关闭，已有结果保留。" : "持续兴趣已开启，计划不代表已完成。"}
          {paused && step?.status === "claimed" ? "已在处理的步骤可能收束。" : null}{!isCurrent ? "当前设置待确认。" : null}</p>
      </details> : null}</header>
    <h3>{activity.title}</h3>
    <div className="life-progress">
      {activity.blocked_reason === "budget_paused" ? <p className="life-unavailable" role="status">
        {isCurrent ? "账号额度不足，生活推进暂缓。" : "上次读取时，生活推进因账号额度不足暂缓。"}
      </p> : null}
      {result && !result.result_suppressed && result.summary ?
        <ActivityDetail label="已有结果" text={result.summary} icon={<Check aria-hidden="true" />} />
        : result?.result_suppressed ? <p className="life-unavailable">结果当前不可用，不再展示内容。</p>
        : !step ? <p className="life-unavailable">暂无已提交结果</p> : null}
      {step ? <ActivityDetail label={stepLabel} text={step.title} date={`${step.plan_date}${step.plan_window_start ? ` ${step.plan_window_start}` : ""}`}
        icon={paused && step.status !== "claimed" ? <Pause aria-hidden="true" /> : <ListTodo aria-hidden="true" />} /> : null}
      {activity.next_step ? <ActivityDetail label={paused ? "保留的后续安排（已暂停）" : "后续计划"}
        text={activity.next_step.title} date={activity.next_step.plan_date} icon={<ArrowRight aria-hidden="true" />} /> : null}
    </div>
  </section>;
}
