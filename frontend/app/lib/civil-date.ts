import { UTCDate } from "@date-fns/utc";

/** 服务端已经给出角色当地的日历日期，用 UTC 承载年月日，避免设备时区再次换算。 */
export function calendarDate(key: string): UTCDate {
  return new UTCDate(`${key}T12:00:00Z`);
}

export function calendarDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** 月历自行创建的日期（如键盘导航的起点）同样按日历日运算。 */
export const calendarDateLib = {
  today: () => new UTCDate(),
  newDate(year: number, month: number, day: number) {
    const date = new UTCDate(0);
    date.setFullYear(year, month, day);
    return date;
  },
};
