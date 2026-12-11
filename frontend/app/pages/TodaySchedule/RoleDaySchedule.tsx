import { ChevronDown } from "lucide-react";
import { useId, useRef } from "react";
import { T2Button } from "~/components/ui/t2-button";
import { T2Switch } from "~/components/ui/t2-switch";
import type { ScheduleBlock, TodaySchedule } from "~/lib/api";
import { businessDate, businessNow } from "~/lib/business-clock";
import { dayScheduleBounds, dayScheduleBoundsExpired } from "./dayScheduleBoundary";
import { scheduleDateLabel, scheduleDayExpired, selectDayScheduleFocus } from "./roleDayScheduleModel";
import "./RoleDaySchedule.css";

const INTERRUPTION_LABELS: Record<ScheduleBlock["interruptibility"], string> = {
  free: "可联系",
  delayed: "可能稍后回复",
  blocked: "暂不适合打扰",
  unknown: "联系情况未知",
};
const SCHEDULE_STATUS_LABELS = {
  pending: "正在安排这一天",
  retrying: "正在重新梳理这一天",
  unavailable: "这一天的细化日程暂不可用",
  superseded: "这一天的安排已更新",
} as const;

type AutonomousLifeControl = {
  enabled: boolean;
  canToggle: boolean;
  busy?: boolean;
  onRequestChange: (next: boolean) => void;
};

type Props = {
  schedule: TodaySchedule | null;
  loading: boolean;
  error: string;
  stale: boolean;
  boundaryExpired?: boolean;
  boundaryBounds?: ReturnType<typeof dayScheduleBounds>;
  refreshPending?: boolean;
  autonomousLife?: AutonomousLifeControl | null;
  onViewMonth?: () => void;
};

export function RoleDaySchedule({
  schedule,
  loading,
  error,
  stale,
  boundaryExpired = false,
  boundaryBounds,
  refreshPending = false,
  autonomousLife = null,
  onViewMonth,
}: Props) {
  const timelineDetailsRef = useRef<HTMLDetailsElement>(null);
  const currentRowRef = useRef<HTMLLIElement>(null);
  const timelineId = useId();
  const blocks = schedule?.blocks ?? [];
  const scheduleReady = schedule?.status === "ready" && blocks.length > 0;
  // current/current_index 由服务端确定，刷新本身不触发滚动或聚焦。
  const { currentIndex, current, next } = selectDayScheduleFocus(schedule);
  const expired = scheduleDayExpired(schedule, businessDate());
  const outdated = stale || expired || boundaryExpired;
  const scheduleStatus = schedule?.status;
  const generationStatus = scheduleStatus && scheduleStatus !== "ready"
    ? SCHEDULE_STATUS_LABELS[scheduleStatus]
    : null;

  function returnToNow() {
    const row = currentRowRef.current;
    const now = businessNow();
    const bounds = boundaryBounds ?? dayScheduleBounds(schedule, now);
    if (!row || outdated || dayScheduleBoundsExpired(bounds, now)) return;
    if (timelineDetailsRef.current) timelineDetailsRef.current.open = true;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  }

  return (
    <section className="role-day-schedule" aria-label="今日日程">
      <header>
        <div>
          <h2>今日日程</h2>
          <div className="role-day-schedule-context">
            <time dateTime={schedule?.schedule_date}>
              {schedule?.schedule_date ? scheduleDateLabel(schedule.schedule_date) : "今天"}
            </time>
            <span>角色时区 · {schedule?.timezone_name || "未知"}</span>
          </div>

        </div>
        <div className="role-day-schedule-actions">
          {autonomousLife ? (
            autonomousLife.canToggle ? (
              <label className="role-day-life-switch">
                <span>自主生活</span>
                <T2Switch
                  aria-label="自主生活"
                  checked={autonomousLife.enabled}
                  disabled={autonomousLife.busy}
                  aria-busy={autonomousLife.busy}
                  onCheckedChange={autonomousLife.onRequestChange}
                />
              </label>
            ) : (
              <span className="role-day-life-status" data-enabled={autonomousLife.enabled ? "true" : undefined}>
                <i aria-hidden="true" />
                {autonomousLife.enabled ? "自主生活已开启" : "自主生活已暂停"}
              </span>
            )
          ) : null}
          {scheduleReady ? (
            <T2Button variant="ghost" size="sm" type="button" className="role-day-schedule-locate"
              aria-controls={timelineId} disabled={currentIndex === null || outdated} onClick={returnToNow}>
              回到现在
            </T2Button>
          ) : null}
          {onViewMonth ? <T2Button variant="ghost" size="sm" type="button"
            className="role-day-schedule-month" onClick={onViewMonth}>月度安排</T2Button> : null}
        </div>
      </header>

      <div className="role-day-schedule-refresh-state" hidden={!outdated}>
        {outdated ? <p className="today-schedule-stale" role="status">
          {refreshPending ? "正在更新 · 显示上次日程"
            : error ? "更新失败 · 显示上次日程"
            : expired ? "日程已过期 · 待更新"
            : "时段已过期 · 待更新"}
        </p> : null}
      </div>
      {loading && !schedule ? (
        <div className="role-day-schedule-state" aria-live="polite">
          <span className="role-day-schedule-pulse" />
          正在读取今日日程
        </div>
      ) : scheduleReady ? (
        <>
          <div className="role-day-schedule-focus" role="region" aria-label="安排速览" aria-live="polite">
            <div className="role-day-schedule-now">
              <span>{outdated ? "上次读取时的计划" : "当前计划"}</span>
              <h3>{current && current.activity_type !== "unknown" ? current.activity : "未知"}</h3>
              {current ? <p>{current.start}–{current.end} · {INTERRUPTION_LABELS[current.interruptibility]}</p>
                : <p>暂无法确定当前时段</p>}
            </div>
            <div className="role-day-schedule-next">
              <span>下一项已知计划</span>
              <h3>{outdated ? "待刷新" : next?.activity ?? (currentIndex === null ? "暂无法确定" : "今天没有后续已知安排")}</h3>
              {!outdated && next ? <p>{next.start}–{next.end}</p> : null}
            </div>
          </div>
          <details className="schedule-day-details" ref={timelineDetailsRef} open><summary className="role-day-schedule-timeline-label"><h3>全天计划</h3><span>{blocks.length} 段<ChevronDown aria-hidden="true" /></span></summary>
          <ol className="today-schedule-timeline" id={timelineId}>
            {blocks.map((block, index) => (
              <li
                className="today-schedule-row"
                key={`${block.start}-${block.end}-${index}`}
                ref={index === currentIndex ? currentRowRef : undefined}
                tabIndex={index === currentIndex ? -1 : undefined}
                data-schedule-current={
                  index === currentIndex
                    ? "true"
                    : "false"
                }
                aria-current={
                  index === currentIndex && !outdated
                    ? "time"
                    : undefined
                }
              >
                <div className="today-schedule-time">
                  <strong>{block.start}</strong>
                  <span>{block.end}</span>
                  <span className="role-day-schedule-marker">
                    {index === currentIndex ? (outdated ? "上次读取时" : "当前计划") : "\u00a0"}
                  </span>
                </div>
                <div className="today-schedule-rail" aria-hidden="true"><span /></div>
                <div className="today-schedule-activity">
                  <div>
                    <h3>{block.activity_type === "unknown" ? "未知" : block.activity}</h3>
                    <span data-interruptibility={block.interruptibility}>
                      {INTERRUPTION_LABELS[block.interruptibility]}
                    </span>
                  </div>
                  {block.note ? <details className="schedule-note"><summary>安排说明</summary><p>{block.note}</p></details> : null}
                </div>
              </li>
            ))}
          </ol></details>
        </>
      ) : generationStatus ? (
        <div className="role-day-schedule-state" aria-live="polite">
          {scheduleStatus === "pending" || scheduleStatus === "retrying"
            ? <span className="role-day-schedule-pulse" />
            : null}
          <div>
            <strong>{generationStatus}</strong>
          </div>
        </div>
      ) : error ? (
        <div className="role-day-schedule-state" role="status">
          {error}
        </div>
      ) : (
        <div className="role-day-schedule-state">
          今天没有安排
        </div>
      )}
    </section>
  );
}
