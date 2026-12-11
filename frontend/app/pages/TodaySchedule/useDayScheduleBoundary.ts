import { useEffect, useMemo, useRef, useState } from "react";
import type { TodaySchedule } from "~/lib/api";
import { businessNow } from "~/lib/business-clock";
import { dayScheduleBounds, dayScheduleBoundsExpired, dayScheduleOffsetChanged,
  nextRoleMidnight, nextRoleOffsetChange } from "./dayScheduleBoundary";

export function useDayScheduleBoundary(schedule: TodaySchedule | null, scope: string,
  enabled: boolean, refresh: () => void) {
  const [clock, setClock] = useState(businessNow);
  const attemptedRef = useRef(new Set<string>());
  const bounds = useMemo(() => scope ? dayScheduleBounds(schedule, businessNow()) : null, [schedule, scope]);
  const now = businessNow();
  const expired = dayScheduleBoundsExpired(bounds, now);

  useEffect(() => {
    attemptedRef.current.clear();
    setClock(businessNow());
  }, [scope]);

  useEffect(() => {
    if (!enabled) return;
    const updateClock = () => setClock(businessNow());
    const resume = () => {
      if (document.visibilityState === "hidden") return;
      updateClock();
      refresh();
    };
    const refreshOnFocus = resume;
    window.addEventListener("t2-business-clock", updateClock);
    window.addEventListener("focus", refreshOnFocus);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("t2-business-clock", updateClock);
      window.removeEventListener("focus", refreshOnFocus);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [enabled, refresh]);

  useEffect(() => {
    if (!enabled || !schedule) return;
    const timestamp = businessNow();
    const snapshot = bounds;
    const midnight = nextRoleMidnight(schedule.timezone_name, timestamp);
    const offsetChange = nextRoleOffsetChange(schedule.timezone_name, timestamp);
    if (snapshot && !dayScheduleBoundsExpired(snapshot, timestamp)) {
      attemptedRef.current.clear();
    }
    const refreshOnce = (key: string) => {
      if (attemptedRef.current.has(key)) return;
      attemptedRef.current.add(key);
      setClock(businessNow());
      refresh();
    };
    if (snapshot && dayScheduleOffsetChanged(snapshot, timestamp)) refreshOnce(`offset:${snapshot.offset}`);
    else if (snapshot && timestamp >= snapshot.expires) refreshOnce(`end:${snapshot.expires}`);
    else if (snapshot?.start != null && timestamp < snapshot.start) refreshOnce(`before:${snapshot.start}`);
    const targets = [snapshot?.expires, midnight, offsetChange].filter((value): value is number => value != null && value > timestamp);
    if (!targets.length) return;
    const target = Math.min(...targets);
    const key = snapshot && target === offsetChange ? `offset:${snapshot.offset}` : `end:${target}`;
    const timer = window.setTimeout(() => refreshOnce(key), target - timestamp);
    return () => window.clearTimeout(timer);
  }, [schedule, bounds, scope, enabled, refresh, clock]);

  return { expired, bounds };
}
