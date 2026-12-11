import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Repeat2, Layers3 } from "lucide-react";
import { useMemo } from "react";
import { T2Button } from "~/components/ui/t2-button";
import type { RoleCalendarEntry, RoleCalendarMonth } from "~/lib/api";
import { collectRoleWorldlineEntries } from "./roleWorldlineModel";
import { calendarEmptyLabel } from "./calendarPresentation";

const KINDS = {
  life_phase: { label: "阶段计划", icon: Layers3 },
  recurring_routine: { label: "日常安排", icon: Repeat2 },
  calendar_event: { label: "事项", icon: CalendarDays },
};

function compactDate(value: string): string {
  return `${Number(value.slice(5, 7))}月${Number(value.slice(8, 10))}日`;
}

function dateRangeLabel(entry: RoleCalendarEntry): string {
  const crossesYear = entry.start_date.slice(0, 4) !== entry.end_date.slice(0, 4);
  const dateRange = entry.start_date === entry.end_date
    ? compactDate(entry.start_date)
    : crossesYear
      ? `${entry.start_date.slice(0, 4)}年${compactDate(entry.start_date)}—${entry.end_date.slice(0, 4)}年${compactDate(entry.end_date)}`
      : `${compactDate(entry.start_date)}—${compactDate(entry.end_date)}`;
  const weekdays = entry.weekdays?.map((day) => "一二三四五六日"[day - 1]).filter(Boolean);
  const recurrence = weekdays?.length ? `每周${weekdays.join("、")}` : null;
  const timeRange = entry.start_time && entry.end_time
    ? `${entry.start_time}—${entry.end_time}`
    : null;
  return [dateRange, recurrence, timeRange].filter(Boolean).join(" · ");
}

function statusLabel(entry: RoleCalendarEntry): string {
  if (entry.status === "completed") return "已发生";
  if (entry.status === "confirmed") return "已确定";
  return "暂定";
}

type Props = {
  calendar: RoleCalendarMonth | null;
  month: string;
  loading: boolean;
  error?: string;
  onPreviousMonth: () => void;
  onNextMonth: () => void;
  onCurrentMonth: () => void;
};

/** 月份内的安排直接显示名称和日期，补充说明按需展开。 */
export function RoleWorldline({ calendar, month, loading, error, onPreviousMonth, onNextMonth, onCurrentMonth }: Props) {
  const entries = useMemo(() => collectRoleWorldlineEntries(calendar), [calendar]);
  const [year, monthNumber] = month.split("-").map(Number);
  const status = calendar?.status;
  const planning = status === "pending" || status === "retrying";
  return <section className="schedule-month" aria-label={`${year}年${monthNumber}月安排`}>
    <header className="schedule-section-heading">
      <div><span className="schedule-eyebrow">月度安排</span><h2>{year}<span> / </span>{String(monthNumber).padStart(2, "0")}</h2></div>
      <nav aria-label="切换月份" className="schedule-month-nav">
        <T2Button variant="ghost" size="icon" onClick={onPreviousMonth} aria-label="上个月"><ChevronLeft aria-hidden="true" /></T2Button>
        <T2Button variant="ghost" size="sm" onClick={onCurrentMonth}>本月</T2Button>
        <T2Button variant="ghost" size="icon" onClick={onNextMonth} aria-label="下个月"><ChevronRight aria-hidden="true" /></T2Button>
      </nav>
    </header>
    <div className="schedule-month-meta" role="status">
      <span>{entries.length} 项安排</span>
      {planning ? <span className="schedule-plan-label">{status === "retrying" ? "重新规划中" : "规划中"}</span> : null}
      {entries.length > 0 && status && !["ready", "pending", "retrying"].includes(status)
        ? <span>{calendarEmptyLabel(calendar, month, loading, error)}</span> : null}
      {loading && entries.length > 0 ? <span>更新中</span> : null}
    </div>
    <div className="schedule-month-list" key={`${month}:${calendar?.role_id}:${calendar?.generation_version}`}>
      {entries.map(entry => {
        const { icon: Icon, label } = KINDS[entry.entry_kind];
        return <details key={entry.calendar_ref} className="schedule-month-item" data-calendar-ref={entry.calendar_ref}>
          <summary>
            <span className="schedule-item-icon"><Icon aria-hidden="true" /></span>
            <span className="schedule-item-copy"><span className="schedule-item-meta">{label}<span>{statusLabel(entry)}</span></span>
              <strong>{entry.title}</strong><span className="schedule-item-date">{dateRangeLabel(entry)}</span></span>
            <ChevronDown className="schedule-disclosure-arrow" aria-hidden="true" />
          </summary>
          <div className="schedule-item-detail">{entry.note || "没有补充说明"}</div>
        </details>;
      })}
      {!entries.length ? <div className="schedule-month-empty" role="status"><CalendarDays aria-hidden="true" /><p>{calendarEmptyLabel(calendar, month, loading, error)}</p></div> : null}
    </div>
  </section>;
}
