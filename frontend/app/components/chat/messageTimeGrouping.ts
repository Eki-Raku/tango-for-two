import { businessDate } from "~/lib/business-clock";
import { zonedCalendarParts } from "~/lib/zoned-calendar";
type TimestampedMessage = {
  timestamp?: number;
};

const MESSAGE_TIME_GAP_MS = 5 * 60 * 1000;
const EPOCH_MILLISECONDS_THRESHOLD = 100_000_000_000;

export function normalizeMessageTimestamp(value: number | undefined): number | null {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return numeric < EPOCH_MILLISECONDS_THRESHOLD ? numeric * 1000 : numeric;
}

type ZonedDateParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
};

function zonedDateParts(value: Date, displayTimezone: string): ZonedDateParts {
  const fallbackTimezone = "Asia/Shanghai";
  let parts;
  try {
    parts = zonedCalendarParts(value, displayTimezone || fallbackTimezone);
  } catch {
    parts = zonedCalendarParts(value, fallbackTimezone);
  }
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: Number(parts.hour), minute: Number(parts.minute) };
}

function calendarKey(parts: ZonedDateParts): string {
  return `${parts.year}-${padTimePart(parts.month)}-${padTimePart(parts.day)}`;
}

function previousCalendarKey(parts: ZonedDateParts): string {
  const previous = new Date(Date.UTC(parts.year, parts.month - 1, parts.day - 1));
  return `${previous.getUTCFullYear()}-${padTimePart(previous.getUTCMonth() + 1)}-${padTimePart(previous.getUTCDate())}`;
}

export function shouldShowMessageTimeSeparator(
  messages: readonly TimestampedMessage[],
  index: number,
  displayTimezone: string = "Asia/Shanghai",
): boolean {
  const currentTimestamp = normalizeMessageTimestamp(messages[index]?.timestamp);
  if (currentTimestamp === null) return false;
  if (index === 0) return true;

  const previousTimestamp = normalizeMessageTimestamp(messages[index - 1]?.timestamp);
  if (previousTimestamp === null) return false;

  const currentDate = zonedDateParts(new Date(currentTimestamp), displayTimezone);
  const previousDate = zonedDateParts(new Date(previousTimestamp), displayTimezone);
  return calendarKey(currentDate) !== calendarKey(previousDate)
    || currentTimestamp - previousTimestamp > MESSAGE_TIME_GAP_MS;
}

function padTimePart(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatMessageTime(
  value: number | undefined,
  displayTimezone: string = "Asia/Shanghai",
  now = businessDate(),
): string {
  const timestamp = normalizeMessageTimestamp(value);
  if (timestamp === null) return "";

  const messageDate = zonedDateParts(new Date(timestamp), displayTimezone);
  const nowDate = zonedDateParts(now, displayTimezone);
  const clock = `${padTimePart(messageDate.hour)}:${padTimePart(messageDate.minute)}`;
  if (calendarKey(messageDate) === calendarKey(nowDate)) return clock;
  if (calendarKey(messageDate) === previousCalendarKey(nowDate)) return `昨天 ${clock}`;

  const calendarDate = `${messageDate.month}月${messageDate.day}日`;
  return messageDate.year === nowDate.year
    ? `${calendarDate} ${clock}`
    : `${messageDate.year}年${calendarDate} ${clock}`;
}
