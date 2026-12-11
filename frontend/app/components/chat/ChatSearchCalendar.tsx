import { ChevronLeft, ChevronRight, Loader2, RotateCw, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { zhCN } from "react-day-picker/locale";
import { Calendar } from "~/components/ui/calendar";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "~/components/ui/sheet";
import { T2Button } from "~/components/ui/t2-button";
import { chatApi } from "~/lib/api/chat";
import { errorUserMessage } from "~/lib/api-error";
import { useT2Notice } from "~/hooks/useT2Notice";
import { T2Toast } from "~/components/ui/t2-toast";
import { businessNow } from "~/lib/business-clock";
import { calendarDate, calendarDateKey, calendarDateLib } from "~/lib/civil-date";
import { historyDateKey } from "./chatHistorySearchModel";

const WEEKDAYS = "日一二三四五六";

/** 底部弹出的月历（参照 Telegram）：没有聊天记录的日子置灰，点有记录的日期直接跳转。 */
export function ChatSearchCalendar({ open, onOpenChange, roleId, backendPath, sessionId, displayTimezone, onPick }: {
  open: boolean; onOpenChange: (open: boolean) => void; roleId: number; backendPath?: string; sessionId: string;
  displayTimezone?: string; onPick: (id: number) => Promise<void>;
}) {
  const todayKey = historyDateKey(businessNow(), displayTimezone);
  const today = calendarDate(todayKey);
  const [month, setMonth] = useState(() => calendarDate(`${todayKey.slice(0, 7)}-01`));
  const [days, setDays] = useState<{ month: string; list: { date: string; count: number; first_message_id: number }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const { notice, showError, clearNotice } = useT2Notice();
  const monthKey = calendarDateKey(month).slice(0, 7);
  const atLatest = month.getFullYear() * 12 + month.getMonth() >= today.getFullYear() * 12 + today.getMonth();

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setDays(null); setError(false);
    chatApi.historyCalendar(roleId, monthKey, backendPath, { expectedSessionId: sessionId, signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setDays({ month: monthKey, list: result.days }); })
      .catch(reason => { if (!controller.signal.aborted) { setError(true); showError(errorUserMessage(reason, "聊天日期读取失败")); } });
    return () => controller.abort();
  }, [open, monthKey, roleId, backendPath, sessionId, revision, showError]);

  const known = useMemo(() => days?.month === monthKey && days.list ? new Map(days.list.map(day => [day.date, day.first_message_id])) : null, [days, monthKey]);
  const shift = (offset: number) => setMonth(current => {
    const next = calendarDate(calendarDateKey(current));
    next.setMonth(next.getMonth() + offset, 1);
    return next;
  });
  const pick = async (date: Date) => {
    const id = known?.get(calendarDateKey(date));
    if (!id || busy) return;
    setBusy(true);
    try { await onPick(id); onOpenChange(false); }
    catch (reason) { showError(errorUserMessage(reason, "无法定位这条记录")); }
    finally { setBusy(false); }
  };

  return <><T2Toast message={notice?.message || ""} tone={notice?.tone} onDismiss={clearNotice} /><Sheet open={open} onOpenChange={onOpenChange}>
    <SheetContent side="bottom" showCloseButton={false} className="chat-search-calendar-sheet">
      <SheetHeader className="chat-search-calendar-head">
        <T2Button variant="ghost" size="icon" className="chat-search-round" aria-label="关闭日历" onClick={() => onOpenChange(false)}><X aria-hidden="true" /></T2Button>
        <SheetTitle>跳到某一天</SheetTitle>
        <SheetDescription className="sr-only">灰色的日子没有聊天记录。</SheetDescription>
      </SheetHeader>
      <div className="chat-search-calendar-caption">
        <p aria-live="polite">{month.getFullYear()} 年 {month.getMonth() + 1} 月</p>
        <span className="chat-calendar-status">{error
          ? <T2Button variant="ghost" size="icon" aria-label="重试" onClick={() => setRevision(value => value + 1)}><RotateCw aria-hidden="true" /></T2Button>
          : days?.month !== monthKey || busy ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-label="正在读取" /> : null}</span>
        <T2Button variant="ghost" size="icon" aria-label="上一月" onClick={() => shift(-1)}><ChevronLeft aria-hidden="true" /></T2Button>
        <T2Button variant="ghost" size="icon" aria-label="下一月" disabled={atLatest} onClick={() => shift(1)}><ChevronRight aria-hidden="true" /></T2Button>
      </div>
      <Calendar mode="single" dateLib={calendarDateLib} hideNavigation showOutsideDays={false} locale={zhCN} className="chat-search-calendar"
        classNames={{ month_caption: "sr-only" }} formatters={{ formatWeekdayName: date => `周${WEEKDAYS[date.getDay()]}` }}
        month={month} onMonthChange={date => setMonth(calendarDateLib.newDate(date.getFullYear(), date.getMonth(), 1))} today={today}
        onSelect={date => { if (date) void pick(date); }}
        disabled={[{ after: today }, date => busy || !known || !known.has(calendarDateKey(date))]} />
    </SheetContent>
  </Sheet></>;
}
