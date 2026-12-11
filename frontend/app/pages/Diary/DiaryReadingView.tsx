import { useState } from "react";
import { ChevronDown, Info } from "lucide-react";
import { T2DiaryCalendar } from "~/components/ui/t2-diary-calendar";
import { T2Checkbox } from "~/components/ui/t2-checkbox";
import { T2Button } from "~/components/ui/t2-button";
import { EmptyStateIllustration } from "~/components/illustrations/EmptyState";
import { cn } from "~/lib/utils";
import { diaryEmptyState, formatDiaryDate } from "./diaryDateNavigation";
import "./diary-reading.css";

type Props = {
  selectedDate: string; todayDate: string; timezoneName: string; latestDate: string | null; entryDateKeys: string[];
  month: Date; onMonthChange: (month: Date) => void; onSelectDate: (date: string) => void;
  hasEntry: boolean; invalidated: boolean; fetching: boolean; fullContent: string; contentError: string;
  calendarLoading: boolean; generating: boolean; loading: boolean; allowEnhanced?: boolean; onRebuild?: (enhanced: boolean) => void; onRetry: () => void;
};

/** 日期定位与阅读直接组成主内容；正文不重复日期工具栏，移动端按需展开月历。 */
export function DiaryReadingView(props: Props) {
  const { selectedDate, todayDate, timezoneName, latestDate, entryDateKeys, month, onMonthChange, onSelectDate,
    hasEntry, invalidated, fetching, fullContent, contentError, calendarLoading, generating, loading, allowEnhanced, onRebuild, onRetry } = props;
  const [enhancedDate, setEnhancedDate] = useState<string | null>(null);
  const enhanced = enhancedDate === selectedDate;
  const [calendarExpanded, setCalendarExpanded] = useState(false);
  const selectedDateInfo = formatDiaryDate(selectedDate);
  const viewingSelectedMonth = month.getFullYear() === Number(selectedDate.slice(0, 4)) && month.getMonth() + 1 === Number(selectedDate.slice(5, 7));
  function selectDate(date: string) {
    onSelectDate(date);
    setCalendarExpanded(false);
  }
  const rebuild = onRebuild && selectedDate < todayDate ? <div className="space-y-2">
    {allowEnhanced && <label className="flex items-center gap-2 text-xs">
      <T2Checkbox checked={enhanced} onCheckedChange={checked => setEnhancedDate(checked === true ? selectedDate : null)} disabled={generating} />
      增强整理，额外调用模型核对正文
    </label>}
    <T2Button type="button" disabled={generating || loading} onClick={() => onRebuild(enhanced)}>
      {generating ? "正在整理…" : invalidated ? "重新整理这天" : "整理这天"}
    </T2Button>
  </div> : null;
  return <div className="diary-reading-view">
    <aside className="diary-date-panel" aria-label="日记日期选择">
      <T2Button type="button" variant="outline" className="diary-calendar-toggle w-full justify-between lg:hidden"
        aria-label="展开或收起日记月历" aria-expanded={calendarExpanded} aria-controls="diary-calendar-panel"
        onClick={() => setCalendarExpanded(expanded => !expanded)}>
        <time dateTime={selectedDate}>{selectedDateInfo.year}{selectedDateInfo.day} · {selectedDateInfo.weekday}</time><ChevronDown className={cn("size-4", calendarExpanded && "rotate-180")} aria-hidden="true" />
      </T2Button>
      <div id="diary-calendar-panel" className={cn("hidden lg:block", calendarExpanded && "block")}>
        <T2DiaryCalendar entryDateKeys={entryDateKeys} selectedDate={selectedDate} todayDateKey={todayDate}
          month={month} onMonthChange={onMonthChange} onSelectDate={selectDate} className="diary-calendar" />
        <div className="diary-calendar-legend"><i aria-hidden="true" />有日记</div>
        {calendarLoading ? <p role="status" className="py-2 text-xs text-muted-foreground">正在读取月份…</p> : null}
      </div>
      <div className="diary-calendar-footer">
        <div className="diary-reader-actions">
          <T2Button size="sm" variant="ghost" disabled={selectedDate === todayDate && viewingSelectedMonth} onClick={() => selectDate(todayDate)}>今天</T2Button>
          <T2Button size="sm" variant="ghost" disabled={!latestDate || (selectedDate === latestDate && viewingSelectedMonth)} onClick={() => latestDate && selectDate(latestDate)}>最近一篇</T2Button>
        </div>
        <details className="diary-date-help text-xs text-muted-foreground">
          <summary aria-label="日记日期与时区说明" title="日记日期与时区说明"><Info className="size-4" aria-hidden="true" /></summary>
          <p>日记日期按角色时区 {timezoneName} 计算。</p>
        </details>
      </div>
      {!viewingSelectedMonth ? <p className="diary-selected-hint">正在阅读 {selectedDate}</p> : null}
    </aside>
    <article className="diary-reader-panel min-w-0" aria-label="所选日期日记">
      <h2 className="sr-only" aria-live="polite">{selectedDateInfo.year}{selectedDateInfo.day} {selectedDateInfo.weekday}</h2>
      <div key={selectedDate} className="diary-reader-body soft-scrollbar min-h-0 whitespace-pre-wrap break-words text-base leading-8 text-foreground"
        tabIndex={hasEntry ? 0 : undefined} aria-label="日记正文" aria-busy={fetching || generating}>
        {contentError ? <div role="alert" className="text-sm"><p>{contentError}</p><T2Button variant="outline" size="sm" onClick={onRetry}>重试</T2Button></div>
          : fetching ? <p role="status" className="text-sm">正在读取日记…</p>
          : hasEntry ? <p className="diary-prose">{fullContent || "这篇日记没有正文。"}</p>
          : invalidated ? <div className="space-y-3 text-sm leading-7">
            <p>记忆纠正后，这天的日记已失效。旧版本仍保留。</p>
            <p className="text-xs text-muted-foreground">重新整理会使用模型调用预算，结果取决于当前可用记录。</p>
            {rebuild}
          </div> : <div className="diary-empty-state text-sm" role="status">
            <EmptyStateIllustration type="empty-diary" width={220} className="mb-1" />
            <p className="text-base font-medium text-foreground">{diaryEmptyState(selectedDate, todayDate)}</p>
            {selectedDate === todayDate ? <p className="text-xs text-muted-foreground">当天的日记在角色当地次日整理。</p> : null}
            {rebuild}
          </div>}
      </div>
    </article>
  </div>;
}
