import { calendarDate } from "../../lib/civil-date";

/** 日历日期来自角色时区上下文；按日期键移动，不转换为账号时区。 */
export function isDiaryDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return year >= 1 && year <= 9999 && date.toISOString().slice(0, 10) === value;
}

/** 与服务端 ISO 日期范围一致；只定位浏览月份，不隐式改选中日。 */
export function diaryMonthFromFields(year: string, month: string): Date | null {
  if (!/^\d{1,4}$/.test(year) || !/^\d{1,2}$/.test(month)) return null;
  const y = Number(year), m = Number(month);
  if (y < 1 || y > 9999 || m < 1 || m > 12) return null;
  return calendarDate(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-01`);
}

export function shiftDiaryMonth(month: Date, offset: number): Date | null {
  const total = month.getFullYear() * 12 + month.getMonth() + offset;
  return diaryMonthFromFields(String(Math.floor(total / 12)), String(((total % 12) + 12) % 12 + 1));
}

/** 只依据角色日期区分空态，不推断生成失败或承诺之后必有正文。 */
export function diaryEmptyState(selectedDate: string, todayDate: string): string {
  if (selectedDate > todayDate) return "这天尚未到来，暂无可查看的日记。";
  return selectedDate === todayDate ? "今天暂无可查看的日记。" : "这天暂无可查看的日记。";
}

export function formatDiaryDate(dateKey: string) {
  const date = calendarDate(dateKey);
  return {
    day: date.toLocaleDateString("zh-CN", { month: "long", day: "numeric" }),
    year: date.toLocaleDateString("zh-CN", { year: "numeric" }),
    weekday: date.toLocaleDateString("zh-CN", { weekday: "long" }),
  };
}
