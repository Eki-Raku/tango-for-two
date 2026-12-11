import { useLocatedMemory } from "~/features/memory/useLocatedMemory";
import { motion, useReducedMotion } from "framer-motion";
import { useEffect } from "react";
import { useSearchParams } from "react-router";
import { SceneReady } from "~/components/transition/SceneCut";
import { DiaryPageSkeleton } from "~/components/loading/T2PageSkeletons";
import { useDelayedBusy } from "~/components/loading/useDelayedBusy";
import { NoCompanionGuide } from "~/components/role/NoCompanionGuide";
import { T2Button } from "~/components/ui/t2-button";
import { T2Toast } from "~/components/ui/t2-toast";
import { useAppConfig } from "~/hooks/useAppConfig";
import { useRosterRoleId } from "~/hooks/useRosterRoleId";
import { currentMemoryScopeKey } from "~/stores/memoryStore";
import { useChatStore, useDiaryStore, selectDiaryLoading, selectSelectedDate } from "~/stores";
import { DiaryReadingView } from "./DiaryReadingView";
import { isDiaryDateKey } from "./diaryDateNavigation";
import { useAccess } from "~/features/access/AccessProvider";

export default function DiaryPage() {
  const runtime = useAppConfig();
  const { can, nativeGame } = useAccess();
  const reducedMotion = useReducedMotion();
  const [params, setParams] = useSearchParams();
  const requestedRole = Number(params.get("role_id"));
  const config = { ...runtime, roleId: useRosterRoleId(requestedRole) };
  const located = useLocatedMemory(config.roleId, config.backendPath);
  const dateParam = params.get("date");
  const invalidDate = Boolean(dateParam !== null && !isDiaryDateKey(dateParam));
  useChatStore(state => state.conversationScopeByRoleId[config.roleId || 0]?.lineageId);
  const scope = config.roleId ? currentMemoryScopeKey(config.roleId) : null;
  const state = useDiaryStore();
  const selectedDate = useDiaryStore(selectSelectedDate);
  const loading = useDiaryStore(selectDiaryLoading);
  const reader = state.loadedScopeKey === scope ? state.reader : null;
  const errorMessage = state.requestedScopeKey === scope ? state.error?.message || "" : "";
  const diaryContext = reader?.diary_context;
  const month = `${String(state.monthAnchor.getFullYear()).padStart(4, "0")}-${String(state.monthAnchor.getMonth() + 1).padStart(2, "0")}`;
  const waitingForDiary = Boolean(config.roleId) && (!config.remoteReady || loading);
  const showDiarySkeleton = useDelayedBusy(waitingForDiary);
  const { loadDiaries, invalidateCache } = state;

  useEffect(() => {
    if (!config.remoteReady || !config.roleId || invalidDate) return;
    invalidateCache();
    void loadDiaries(config.roleId, false, dateParam ? { date: dateParam } : {});
    const refresh = (event: Event) => {
      const detail = (event as CustomEvent<{ roleId?: number }>).detail;
      if (!detail?.roleId || detail.roleId === config.roleId) {
        invalidateCache();
        void loadDiaries(config.roleId, true);
      }
    };
    window.addEventListener("t2-world-state-changed", refresh);
    return () => window.removeEventListener("t2-world-state-changed", refresh);
  }, [config.remoteReady, config.roleId, scope, dateParam, invalidDate, loadDiaries, invalidateCache]);

  useEffect(() => {
    if (located.date && located.record?.presentation?.view === "current" && dateParam !== located.date) {
      setParams(previous => { const next = new URLSearchParams(previous); next.set("date", located.date!); return next; }, { replace: true });
    }
  }, [located.date, located.record, dateParam, setParams]);

  const selectDate = (date: string) => {
    if (dateParam === date) state.selectDate(date);
    else setParams(previous => { const next = new URLSearchParams(previous); next.set("date", date); next.delete("memory_id"); return next; }, { replace: true });
  };
  const selectedEntry = reader?.selected_date === selectedDate ? reader.selected_entry : null;
  const invalidated = Boolean(!selectedEntry && diaryContext?.invalidated_dates.some(item => item.date === selectedDate));
  const fetching = state.refreshing && reader?.selected_date !== selectedDate;
  const clearLocation = () => setParams(previous => {
    const next = new URLSearchParams(previous);
    next.delete("memory_id"); next.delete("date"); next.delete("view");
    return next;
  });

  return <div className="diary-page t2-diary soft-scrollbar page-shell flex h-full min-h-0 w-full flex-col overflow-y-auto pb-2 lg:overflow-hidden">
    <SceneReady state={!config.remoteReady ? "pending" : !config.roleId ? "empty" : errorMessage || located.error || invalidDate ? "error" : !reader || located.loading ? "pending" : "ready"} />
    <h1 className="sr-only">日记</h1>
    <T2Toast message={state.requestedScopeKey === scope ? state.notice : ""} tone={state.notice === errorMessage ? "error" : "info"} onDismiss={state.clearNotice} />
    <section className="min-h-0 lg:flex-1">
      {located.requested && located.loading ? <p role="status" className="p-6">正在定位日记…</p>
        : located.error ? <p role="alert" className="p-6">{located.error}</p>
        : located.record?.presentation?.view === "history" ? <article aria-label="已定位的历史日记" className="m-4 rounded-[8px] border-2 border-[var(--t2-accent)] p-6 overflow-y-auto max-h-full">
          <h2 className="font-semibold">{located.record.title || located.date || "历史日记"}</h2><p className="mt-2 text-sm text-muted-foreground">此篇日记当前未生效</p><p className="mt-5 whitespace-pre-wrap break-words leading-8">{located.record.content}</p>
          <T2Button variant="ghost" onClick={clearLocation}>返回当前日记</T2Button>
        </article> : !config.roleId ? (
          <NoCompanionGuide
            eyebrow="日记"
            title="暂无日记"
            description="选择或创建角色后，这里会按 TA 的当地时间记录每天的日记。"
            returnTo="/diary"
          />
        )
        : invalidDate ? <p role="alert" className="py-6 text-sm">日期格式无效。<T2Button variant="ghost" onClick={clearLocation}>返回日记</T2Button></p>
        : showDiarySkeleton ? <DiaryPageSkeleton />
        : !reader || !diaryContext || !selectedDate ? <div className="py-6 text-sm" role="status">
          {errorMessage || "正在读取日记…"}
          {errorMessage ? <T2Button variant="ghost" onClick={() => void loadDiaries(config.roleId)}>重试</T2Button> : null}
        </div> : <motion.div className="h-full min-h-0" initial={reducedMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }} transition={{ duration: reducedMotion ? 0 : 0.15 }}>
          <DiaryReadingView selectedDate={selectedDate} todayDate={diaryContext.local_date} timezoneName={diaryContext.timezone_name}
            latestDate={reader.latest_date} entryDateKeys={reader.month === month ? reader.entry_dates : []}
            month={state.monthAnchor} onMonthChange={state.setMonthAnchor} onSelectDate={selectDate}
            hasEntry={Boolean(selectedEntry)} invalidated={invalidated} fetching={fetching}
            fullContent={selectedEntry?.content || ""} contentError={errorMessage} calendarLoading={state.refreshing}
            generating={state.generating} loading={loading}
            onRetry={() => void loadDiaries(config.roleId)}
            allowEnhanced={nativeGame}
            onRebuild={!reader.shared && !reader.role_archived && can("diary.manage")
              ? enhanced => void state.generateDiary(config.roleId, config.companionName, selectedDate, { force: nativeGame, enhanced })
              : undefined} />
        </motion.div>}
    </section>
  </div>;
}
