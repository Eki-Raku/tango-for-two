import "~/pages/Chat/ChatLifeActivitySummary.css";
import { businessDate } from "~/lib/business-clock";
import { zonedCalendarDate } from "~/lib/zoned-calendar";
import { useCallback, useEffect, useRef, useState } from "react";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import { useOutletContext } from "react-router";
import { SceneLink as Link } from "~/components/transition/SceneCut";

import { NoCompanionGuide } from "~/components/role/NoCompanionGuide";
import { useAppConfig } from "~/hooks/useAppConfig";
import { useAccess } from "~/features/access/AccessProvider";
import {
  scheduleApi,
  type RoleCalendarMonth,
  type TodaySchedule,
} from "~/lib/api";
import { SceneReady } from "~/components/transition/SceneCut";
import { errorUserMessage } from "~/lib/api-error";
import { createAccountSessionKey, selectCurrentAuthSessionId } from "~/lib/account-scope";
import { selectRoles, useAuthStore, useChatStore, useRoleStore } from "~/stores";
import { RequestDeduplicator } from "~/stores/utils";
import { LatestScheduleLoadingOwner } from "./scheduleRequestOwnership";
import { useDayScheduleBoundary } from "./useDayScheduleBoundary";
import { dayScheduleBounds, dayScheduleBoundsExpired } from "./dayScheduleBoundary";
import { resolveAutonomousLifeState } from "./roleDayScheduleModel";

import { RoleDaySchedule } from "./RoleDaySchedule";
import { RoleWorldline } from "./RoleWorldline";
import "./ScheduleScene.css";
import { ChatLifeActivitySummary } from "~/pages/Chat/ChatLifeActivitySummary";
import type { useChatLifeSnapshot } from "~/pages/Chat/useChatLifeSnapshot";


const calendarCache = new Map<string, RoleCalendarMonth>();
const todayCache = new Map<string, TodaySchedule>();
const ensureRequested = new Set<string>();
const WORLD_STATE_CHANGED_EVENT = "t2-world-state-changed";

type WorldStateChangedDetail = {
  roleId?: number;
  kinds?: string[];
  dates?: string[];
  reason?: string;
};

function shiftMonth(month: string, delta: number): string {
  const [year, monthNumber] = month.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, monthNumber - 1 + delta, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

function calendarKey(
  accountSessionKey: string,
  roleId: number,
  month: string,
): string {
  return `${accountSessionKey}::${roleId}::${month}`;
}

function todayKey(
  accountSessionKey: string,
  roleId: number,
): string {
  return `${accountSessionKey}::${roleId}`;
}

function roleDate(timezone?: string): string | undefined {
  if (!timezone) return undefined;
  try {
    return zonedCalendarDate(businessDate(), timezone);
  } catch {
    return undefined;
  }
}

export default function TodaySchedulePage() {
  const config = useAppConfig();
  const accountId = useAuthStore((store) => store.user?.user_id || "");
  const authSessionId = useAuthStore(selectCurrentAuthSessionId);
  const world = useChatStore(state => state.conversationScopeByRoleId[config.roleId || 0]);
  const accountSessionKey = createAccountSessionKey({
    backendPath: config.backendPath,
    accountId,
    sessionId: authSessionId,
  });
  if (!accountSessionKey) return null;
  const scheduleScopeKey = JSON.stringify([accountSessionKey, config.roleId, world?.chapterId, world?.lineageId]);
  return <ScopedTodaySchedulePage key={scheduleScopeKey} scheduleScopeKey={scheduleScopeKey} />;
}

export function ScopedTodaySchedulePage({ scheduleScopeKey }: { scheduleScopeKey: string }) {
  const life = useOutletContext<ReturnType<typeof useChatLifeSnapshot>>();
  const access = useAccess();
  const canManage = access.can("events.manage");
  const config = useAppConfig();
  const [selectedMonth, setMonth] = useState<string | null>(null);
  const [calendar, setCalendar] = useState<RoleCalendarMonth | null>(null);
  const [todaySchedule, setTodaySchedule] = useState<TodaySchedule | null>(null);
  const scopedToday = todaySchedule?.role_id === config.roleId ? todaySchedule : null;
  const scopedCalendar = calendar?.role_id === config.roleId ? calendar : null;
  const roleToday = roleDate(scopedToday?.timezone_name || scopedCalendar?.timezone_name)
    ?? (life?.lifeSnapshot?.role_id === config.roleId ? life.lifeSnapshot.role_local_time?.slice(0, 10) : undefined);
  const currentMonth = roleToday?.slice(0, 7) || "";
  const month = selectedMonth ?? currentMonth;
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [todayLoading, setTodayLoading] = useState(false);
  const [calendarError, setCalendarError] = useState("");
  const [todayError, setTodayError] = useState("");
  const [todayStale, setTodayStale] = useState(false);
  const [todayRefreshing, setTodayRefreshing] = useState(false);
  const [backgroundConfirm, setBackgroundConfirm] = useState<{ scope: string; enabled: boolean } | null>(null);
  const [backgroundBusy, setBackgroundBusy] = useState(false);
  const calendarRef = useRef<RoleCalendarMonth | null>(null);
  const todayRef = useRef<TodaySchedule | null>(null);
  const worldlineRef = useRef<HTMLDivElement>(null);
  const scheduleScopeKeyRef = useRef(scheduleScopeKey);
  scheduleScopeKeyRef.current = scheduleScopeKey;
  const roleScopeKey = todayKey(scheduleScopeKey, config.roleId);
  const roleScopeKeyRef = useRef(roleScopeKey);
  roleScopeKeyRef.current = roleScopeKey;
  const calendarRequestsRef = useRef(new RequestDeduplicator());
  const todayRequestsRef = useRef(new RequestDeduplicator());
  const todayReadRef = useRef<{ controller: AbortController; recheck: boolean } | null>(null);
  const calendarLoadingOwnerRef = useRef(new LatestScheduleLoadingOwner());
  const todayLoadingOwnerRef = useRef(new LatestScheduleLoadingOwner());

  useEffect(() => {
    calendarRequestsRef.current.cancelAll();
    todayRequestsRef.current.cancelAll();
    todayReadRef.current = null;
    calendarLoadingOwnerRef.current.reset();
    todayLoadingOwnerRef.current.reset();
    calendarCache.clear();
    todayCache.clear();
    ensureRequested.clear();
    setMonth(null);
    calendarRef.current = null;
    todayRef.current = null;
    setCalendar(null);
    setTodaySchedule(null);
    setCalendarLoading(false);
    setTodayLoading(false);
    setTodayRefreshing(false);
    setTodayStale(false);
    setTodayError("");
  }, [scheduleScopeKey, config.roleId]);

  useEffect(() => {
    calendarRef.current = calendar;
  }, [calendar]);

  useEffect(() => {
    todayRef.current = todaySchedule;
  }, [todaySchedule]);

  const loadCalendar = useCallback(async (initial = false) => {
    if (!config.remoteReady || !config.roleId || !month) return;
    if (initial) setCalendarError("");
    const requestScopeKey = scheduleScopeKey;
    const key = calendarKey(requestScopeKey, config.roleId, month);
    const controller = calendarRequestsRef.current.create("calendar");
    const cached = calendarCache.get(key);
    const shouldStartLoading = calendarLoadingOwnerRef.current.begin(controller, initial && !cached);
    if (cached) {
      setCalendar(cached);
      calendarRef.current = cached;
    } else if (initial) {
      setCalendar(null);
      if (shouldStartLoading) setCalendarLoading(true);
    }
    try {
      const result = await scheduleApi.fetchCalendar(
        config.roleId,
        month,
        config.backendPath,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (requestScopeKey !== scheduleScopeKeyRef.current) return;
      calendarCache.set(key, result);
      setCalendar(result);
      setCalendarError("");
      if (result.status === "ready" || result.status === "superseded") ensureRequested.delete(key);
      if (canManage && month === currentMonth && ["missing", "unavailable", "superseded"].includes(result.status) && !ensureRequested.has(key)) {
        ensureRequested.add(key);
        try {
          const ensured = await scheduleApi.ensureCalendar(
            config.roleId,
            month,
            config.backendPath,
            controller.signal,
          );
          if (controller.signal.aborted) return;
          if (requestScopeKey !== scheduleScopeKeyRef.current) return;
          const updated = { ...result, status: ensured.status, generation_version: ensured.generation_version };
          calendarCache.set(key, updated);
          setCalendar(updated);
        } catch (reason) {
          ensureRequested.delete(key);
          throw reason;
        }
      }
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (requestScopeKey !== scheduleScopeKeyRef.current) return;
      if (!calendarRef.current) {
        setCalendarError(errorUserMessage(reason, "生活轨迹暂时无法读取"));
      }
    } finally {
      calendarRequestsRef.current.release("calendar", controller);
      if (
        requestScopeKey === scheduleScopeKeyRef.current
        && calendarLoadingOwnerRef.current.finish(controller)
      ) setCalendarLoading(false);
    }
  }, [scheduleScopeKey, config.backendPath, config.remoteReady, config.roleId, month, currentMonth, canManage]);

  const loadToday = useCallback(async (initial = false, coalesce = false): Promise<void> => {
    if (!config.remoteReady || !config.roleId) return;
    // 边界、时钟响应头与前台恢复共用这一条读取链，不重复取消同一次读取。
    if (coalesce && todayRequestsRef.current.has("today")) {
      if (todayReadRef.current) todayReadRef.current.recheck = true;
      return;
    }
    const requestScopeKey = scheduleScopeKey;
    const key = todayKey(requestScopeKey, config.roleId);
    const controller = todayRequestsRef.current.create("today");
    const read = { controller, recheck: false };
    todayReadRef.current = read;
    const cached = todayCache.get(key);
    const shouldStartLoading = todayLoadingOwnerRef.current.begin(controller, initial && !cached);
    if (cached) {
      setTodaySchedule(cached);
      todayRef.current = cached;
    }
    if (shouldStartLoading) setTodayLoading(true);
    setTodayRefreshing(true);
    try {
      let result = await scheduleApi.fetchToday(
        config.roleId,
        config.backendPath,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (requestScopeKey !== scheduleScopeKeyRef.current) return;
      if (key !== roleScopeKeyRef.current || result.role_id !== config.roleId) return;
      if (canManage && (result.source === "missing" || result.status === "superseded")) {
        result = await scheduleApi.ensureToday(config.roleId, config.backendPath, controller.signal);
        if (controller.signal.aborted || requestScopeKey !== scheduleScopeKeyRef.current) return;
        if (key !== roleScopeKeyRef.current || result.role_id !== config.roleId) return;
      }
      todayCache.set(key, result);
      todayRef.current = result;
      setTodaySchedule(result);
      setTodayError("");
      setTodayStale(false);
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (requestScopeKey !== scheduleScopeKeyRef.current) return;
      if (key !== roleScopeKeyRef.current) return;
      const message = errorUserMessage(
        reason,
        "今日日程暂时无法读取",
      );
      setTodayError(message);
      setTodayStale(Boolean(todayRef.current || cached));
    } finally {
      todayRequestsRef.current.release("today", controller);
      if (!controller.signal.aborted && key === roleScopeKeyRef.current) setTodayRefreshing(false);
      if (
        requestScopeKey === scheduleScopeKeyRef.current
        && todayLoadingOwnerRef.current.finish(controller)
      ) setTodayLoading(false);
      if (todayReadRef.current === read && !controller.signal.aborted && key === roleScopeKeyRef.current) {
        todayReadRef.current = null;
        const now = businessDate().getTime();
        const bounds = dayScheduleBounds(todayRef.current, now);
        // 边界可能在合并的旧读取期间越过；仅补一次仍未取得的有效边界读取。
        if (read.recheck && dayScheduleBoundsExpired(bounds, now)) {
          void loadToday();
        }
      }
    }
  }, [
    scheduleScopeKey,
    config.backendPath,
    config.remoteReady,
    config.roleId,
    canManage,
  ]);

  useEffect(() => {
    if (!config.remoteReady || !config.roleId) {
      setCalendar(null);
      setCalendarLoading(false);
      return;
    }
    void loadCalendar(true);
    const requests = calendarRequestsRef.current;
    const refreshOnFocus = () => void loadCalendar();
    window.addEventListener("focus", refreshOnFocus);
    return () => {
      window.removeEventListener("focus", refreshOnFocus);
      requests.cancelAll();
    };
  }, [config.remoteReady, config.roleId, loadCalendar]);

  useEffect(() => {
    if (!config.remoteReady || !config.roleId) {
      setTodaySchedule(null);
      setTodayLoading(false);
      return;
    }
    void loadToday(true);
    const requests = todayRequestsRef.current;
    return () => {
      requests.cancelAll();
    };
  }, [config.remoteReady, config.roleId, loadToday]);

  useEffect(() => {
    if (calendar?.status !== "pending") return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && !calendarRequestsRef.current.has("calendar")) void loadCalendar();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [calendar?.status, loadCalendar]);

  const visibleToday = roleToday && scopedToday && scopedToday.schedule_date <= roleToday ? scopedToday : null;
  const currentMonthPublished = scopedCalendar?.status === "ready"
    && scopedCalendar.month === currentMonth;
  const todayPending = scopedToday?.status === "pending" || scopedToday?.status === "retrying";
  const todayAwaitingCalendar = scopedToday?.source === "missing" && scopedToday.generation_version === 0;

  useEffect(() => {
    if (!todayPending && !(currentMonthPublished && todayAwaitingCalendar)) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && !todayRequestsRef.current.has("today")) void loadToday();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [currentMonthPublished, todayAwaitingCalendar, todayPending, loadToday]);

  const refreshToday = useCallback(() => { void loadToday(false, true); }, [loadToday]);
  const boundary = useDayScheduleBoundary(scopedToday, roleScopeKey,
    config.remoteReady && Boolean(config.roleId), refreshToday);

  useEffect(() => {
    if (!config.remoteReady || !config.roleId) return;
    const refreshWorldState = (rawEvent: Event) => {
      const detail = (
        rawEvent as CustomEvent<WorldStateChangedDetail>
      ).detail || {};
      if (detail.roleId !== config.roleId) return;
      const kinds = new Set(detail.kinds || []);
      if (
        (kinds.size === 0 || kinds.has("timeline"))
        && (todayRef.current?.source === "shared" || todayRef.current?.source === "shared_paused")
      ) {
        void useRoleStore.getState().loadRoles(config.roleId);
      }
      if (
        kinds.size === 0
        || kinds.has("role_calendar")
        || kinds.has("timeline")
      ) {
        void loadCalendar();
      }
      if (
        kinds.size === 0
        || kinds.has("role_daily_schedule")
        || kinds.has("role_calendar")
        || kinds.has("timeline")
      ) {
        void loadToday();
      }
    };
    window.addEventListener(
      WORLD_STATE_CHANGED_EVENT,
      refreshWorldState,
    );
    return () => {
      window.removeEventListener(
        WORLD_STATE_CHANGED_EVENT,
        refreshWorldState,
      );
    };
  }, [
    config.remoteReady,
    config.roleId,
    loadCalendar,
    loadToday,
  ]);
  const selectedCalendar = scopedCalendar?.month === month ? scopedCalendar : null;
  const visibleCalendar = selectedCalendar && month > currentMonth
    ? { ...selectedCalendar, status: "missing" as const, generation_version: 0, current_phase: null, days: [] }
    : selectedCalendar;
  const roles = useRoleStore(selectRoles);
  const currentRoleItem = config.roleId ? roles.find((item) => item.role_id === config.roleId) : undefined;
  const autonomousState = resolveAutonomousLifeState(currentRoleItem, visibleToday);
  const sharedBackground = autonomousState.shared && !autonomousState.archived ? autonomousState.enabled : null;
  const requestedBackground = backgroundConfirm?.scope === scheduleScopeKey ? backgroundConfirm.enabled : null;
  const canManageAutonomous = access.can("roles.manage") && !autonomousState.archived;
  const saveSharedBackground = async () => {
    if (!config.roleId || requestedBackground === null || backgroundBusy) return;
    const identity = scheduleScopeKeyRef.current;
    setBackgroundBusy(true);
    try {
      await scheduleApi.setSharedBackground(config.roleId, requestedBackground, config.backendPath);
      if (identity === scheduleScopeKeyRef.current) {
        setBackgroundConfirm(null);
        await Promise.all([
          loadToday(false, true),
          loadCalendar(),
          useRoleStore.getState().loadRoles(config.roleId),
        ]);
      }
    } catch (error) {
      if (identity === scheduleScopeKeyRef.current) {
        setTodayError(errorUserMessage(error, "暂时无法调整自主生活设置"));
        void useRoleStore.getState().loadRoles(config.roleId);
      }
    } finally {
      setBackgroundBusy(false);
    }
  };

  return (
    <div className="today-schedule-page t2-schedule page-shell soft-scrollbar h-full min-h-0 w-full">
      <SceneReady state={!config.remoteReady ? "pending" : !config.roleId ? "empty" : todayError || calendarError ? "error" : visibleToday && visibleCalendar ? "ready" : "pending"} />
      {config.roleId && calendarError && !calendar ? <p className="role-calendar-error" role="status">{calendarError}</p> : null}
      {!config.roleId ? (
        <NoCompanionGuide
          eyebrow="日程"
          title="暂无日程"
          description="选择角色后，这里会显示 TA 今天的日程和本月安排。"
          returnTo="/schedule"
          className="today-schedule-empty"
        />
      ) : (
        <div className="schedule-scene">
          <div className="schedule-day-column soft-scrollbar">
            <RoleDaySchedule
              schedule={visibleToday}
              loading={todayLoading}
              error={todayError}
              stale={todayStale}
              boundaryExpired={boundary.expired}
              boundaryBounds={boundary.bounds}
              refreshPending={todayRefreshing}
              autonomousLife={sharedBackground !== null ? {
                enabled: sharedBackground,
                canToggle: canManageAutonomous,
                busy: backgroundBusy,
                onRequestChange: (next) => setBackgroundConfirm({ scope: scheduleScopeKey, enabled: next }),
              } : null}
              onViewMonth={() => {
                worldlineRef.current?.focus({ preventScroll: true });
                worldlineRef.current?.scrollIntoView({ block: "start", behavior: "instant" });
              }}
            />

          </div>
          <div ref={worldlineRef} tabIndex={-1} className="role-schedule-month-target soft-scrollbar"
            role="region" aria-label="月度安排">
            {month ? <RoleWorldline
              calendar={visibleCalendar}
              month={month}
              loading={calendarLoading}
              error={calendarError}
              onPreviousMonth={() => setMonth(shiftMonth(month, -1))}
              onNextMonth={() => setMonth(shiftMonth(month, 1))}
              onCurrentMonth={() => setMonth(null)}
            /> : <p role="status">{todayError || "正在读取角色当地月份…"}</p>}
            {life?.lifeSnapshot?.role_id === config.roleId && life.lifeSnapshot.life_activity ? <section className="schedule-interest">
              {life.lifeSnapshotStatus !== "current" ? <p className="life-snapshot-time" role="status">显示上次近况 · 当前状态待确认</p> : null}
              <ChatLifeActivitySummary activity={life.lifeSnapshot.life_activity} isCurrent={life.lifeSnapshotStatus === "current"} />
            </section> : null}
            {access.canVisit("/memory") && <Link className="schedule-memory-link" to="/memory">查看已发生的经历 →</Link>}
          </div>
        </div>
      )}
      <ThemedDialog open={requestedBackground !== null} busy={backgroundBusy}
        title={requestedBackground ? "开启自主生活？" : "暂停自主生活？"}
        description={requestedBackground
          ? "开启后，TA 会按当地时间安排日程、整理记忆并撰写日记，期间会消耗账号额度。"
          : "暂停后不再生成新的日常安排；已有的日程、记忆与日记仍可随时查看。"}
        confirmLabel={requestedBackground ? "开启" : "暂停"}
        onConfirm={() => void saveSharedBackground()} onClose={() => setBackgroundConfirm(null)} />
    </div>
  );
}
