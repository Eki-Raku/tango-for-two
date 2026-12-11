import { T2Label } from "~/components/ui/t2-label";
import { useEffect, useId, useMemo, useState } from "react";
import { useDayPicker, type MonthCaptionProps } from "react-day-picker";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { zhCN } from "react-day-picker/locale";

import { Calendar } from "~/components/ui/calendar";
import { T2Button } from "~/components/ui/t2-button";
import { T2Input } from "~/components/ui/t2-input";
import { T2Select } from "~/components/ui/t2-select";
import { diaryMonthFromFields, shiftDiaryMonth } from "~/pages/Diary/diaryDateNavigation";
import { calendarDate, calendarDateKey, calendarDateLib } from "~/lib/civil-date";
import { cn } from "~/lib/utils";

const firstMonth = diaryMonthFromFields("1", "1")!;
const lastMonth = diaryMonthFromFields("9999", "12")!;
const lastDate = calendarDate("9999-12-31");
const MONTH_OPTIONS = Array.from({ length: 12 }, (_, index) => ({ value: String(index + 1), label: `${index + 1}月` }));

function DiaryMonthCaption({ calendarMonth, displayIndex: _displayIndex, children, className, ...props }: MonthCaptionProps) {
  const { goToMonth } = useDayPicker();
  const visibleYear = calendarMonth.date.getFullYear(), visibleMonth = calendarMonth.date.getMonth() + 1;
  const [choosing, setChoosing] = useState(false);
  const [year, setYear] = useState(String(visibleYear));
  const [month, setMonth] = useState(String(visibleMonth));
  const [error, setError] = useState("");
  const pickerId = useId();
  useEffect(() => {
    setYear(String(visibleYear)); setMonth(String(visibleMonth)); setChoosing(false); setError("");
  }, [visibleMonth, visibleYear]);
  const move = (offset: number) => {
    const next = shiftDiaryMonth(calendarMonth.date, offset);
    if (next) goToMonth(next);
  };
  return <div {...props} className={cn("w-full", className)}>
    <span className="sr-only">{children}</span>
    <div className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto_auto] items-center gap-1">
      <T2Button variant="ghost" size="icon" className="size-7" aria-label="上一年"
        disabled={!shiftDiaryMonth(calendarMonth.date, -12)} onClick={() => move(-12)}><ChevronsLeft aria-hidden="true" /></T2Button>
      <T2Button variant="ghost" size="icon" className="size-7" aria-label="上一月"
        disabled={!shiftDiaryMonth(calendarMonth.date, -1)} onClick={() => move(-1)}><ChevronLeft aria-hidden="true" /></T2Button>
      <T2Button variant="ghost" size="sm" className="min-w-0 px-1" aria-label={`选择年月，当前${visibleYear}年${visibleMonth}月`}
        aria-expanded={choosing} aria-controls={pickerId} onClick={() => setChoosing(open => !open)}>
        {visibleYear}年{visibleMonth}月
      </T2Button>
      <T2Button variant="ghost" size="icon" className="size-7" aria-label="下一月"
        disabled={!shiftDiaryMonth(calendarMonth.date, 1)} onClick={() => move(1)}><ChevronRight aria-hidden="true" /></T2Button>
      <T2Button variant="ghost" size="icon" className="size-7" aria-label="下一年"
        disabled={!shiftDiaryMonth(calendarMonth.date, 12)} onClick={() => move(12)}><ChevronsRight aria-hidden="true" /></T2Button>
    </div>
    {choosing ? <form id={pickerId} className="mt-2 grid grid-cols-2 gap-2" noValidate onSubmit={event => {
      event.preventDefault();
      const target = diaryMonthFromFields(year, month);
      if (!target) { setError("请输入1至9999的整数年份，并选择月份。"); return; }
      goToMonth(target); setChoosing(false); setError("");
    }}>
      <T2Label className="min-w-0 text-xs">年份<T2Input inputMode="numeric" value={year} aria-label="日记年份"
        aria-invalid={Boolean(error)} onChange={event => { setYear(event.target.value); setError(""); }} /></T2Label>
      <T2Label className="min-w-0 text-xs">月份<T2Select aria-label="日记月份" options={MONTH_OPTIONS}
        value={month} onValueChange={setMonth} /></T2Label>
      {error ? <p role="alert" className="col-span-2 text-xs text-destructive">{error}</p> : null}
      <T2Button type="submit" size="sm" variant="outline" className="col-span-2">跳转到年月</T2Button>
    </form> : null}
  </div>;
}

export type T2DiaryCalendarProps = {
  entryDateKeys: string[];
  selectedDate?: string;
  todayDateKey?: string;
  month: Date;
  onMonthChange: (month: Date) => void;
  onSelectDate: (dateKey: string) => void;
  className?: string;
};

export function T2DiaryCalendar({
  entryDateKeys,
  selectedDate,
  todayDateKey,
  month,
  onMonthChange,
  onSelectDate,
  className,
}: T2DiaryCalendarProps) {
  const entryDates = useMemo(() => entryDateKeys.map(calendarDate), [entryDateKeys]);
  const selected = selectedDate ? calendarDate(selectedDate) : undefined;
  const displayMonth = useMemo(() => calendarDateLib.newDate(month.getFullYear(), month.getMonth(), 1), [month]);

  return (
    <Calendar
      mode="single"
      dateLib={calendarDateLib}
      hideNavigation
      startMonth={firstMonth}
      endMonth={lastMonth}
      disabled={[{ before: firstMonth }, { after: lastDate }]}
      components={{ MonthCaption: DiaryMonthCaption }}
      classNames={{ month_caption: "diary-month-caption w-full" }}
      locale={zhCN}
      labels={{
        labelDayButton: (date, modifiers, options, dateLib) => {
          const localeLabel = zhCN.labels!.labelDayButton!;
          const label = typeof localeLabel === "function" ? localeLabel(date, modifiers, options, dateLib) : localeLabel;
          return modifiers.hasEntry ? `${label}，有日记` : label;
        },
      }}
      month={displayMonth}
      selected={selected}
      today={todayDateKey ? calendarDate(todayDateKey) : undefined}
      onMonthChange={onMonthChange}
      onSelect={(date) => {
        if (!date) return;
        onSelectDate(calendarDateKey(date));
      }}
      modifiers={{ hasEntry: entryDates }}
      modifiersClassNames={{
        hasEntry:
          "diary-day-has-entry [&_button]:relative [&_button]:after:absolute [&_button]:after:bottom-1 [&_button]:after:left-1/2 [&_button]:after:size-1 [&_button]:after:-translate-x-1/2 [&_button]:after:bg-primary/70 [&_button[data-selected-single=true]]:after:bg-primary-foreground",
      }}
      className={cn("[--cell-size:2.45rem]", className)}
    />
  );
}
