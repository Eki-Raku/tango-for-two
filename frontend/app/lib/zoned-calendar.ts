const formatters = new Map<string, Intl.DateTimeFormat>();

/** Read Gregorian wall-clock fields from an instant without using the machine timezone. */
export function zonedCalendarParts(instant: Date | number, timeZone: string) {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    if (formatters.size >= 16) formatters.delete(formatters.keys().next().value!);
    formatters.set(timeZone, format);
  }
  const parts = format.formatToParts(instant);
  const get = (kind: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === kind)!.value;
  return {
    year: get("year"), month: get("month"), day: get("day"),
    hour: get("hour"), minute: get("minute"), second: get("second"),
  };
}

export function zonedCalendarDate(instant: Date | number, timeZone: string): string {
  const { year, month, day } = zonedCalendarParts(instant, timeZone);
  return [year, month, day].join("-");
}
