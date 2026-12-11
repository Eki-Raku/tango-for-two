import { useSceneNavigate } from "~/components/transition/SceneCut";
import { useAccess } from "~/features/access/AccessProvider";
import {
  ChevronLeft,
  ChevronRight,
  ListFilter,
  BrainCircuit,
  CircleCheckBig,
  CircleX,
  Clock3,
  ImageIcon,
  HeartHandshake,
  LoaderCircle,
  MessageCircleWarning,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { SceneLink as Link } from "~/components/transition/SceneCut";

import { SceneReady } from "~/components/transition/SceneCut";
import { PageShell } from "~/components/loading/PageShell";
import { T2ContextPanel } from "~/components/ui/t2-context-panel";
import "./Tasks.css";
import { TaskMemoryDetails } from "./TaskMemoryDetails";
import type { TaskMemoryTraceItem } from "~/lib/api/tasks";
import { Badge } from "~/components/ui/badge";
import { T2Button } from "~/components/ui/t2-button";
import { T2Select } from "~/components/ui/t2-select";
import { T2Toast } from "~/components/ui/t2-toast";
import { useT2Notice } from "~/hooks/useT2Notice";
import {
  formatTaskTime,
  taskActionLabel,
  taskRefreshDelay,
  taskStatusLabel,
} from "~/features/tasks/taskCenterDomain";
import { useAppConfig } from "~/hooks/useAppConfig";
import { rememberStartedAvatarTask } from "~/hooks/useAvatarGenerationTasks";
import {
  taskCenterApi,
  type TaskCenterItem,
  type TaskCenterReport,
  type TaskCenterFilter,
} from "~/lib/api/tasks";
import { errorDiagnosticDetail, errorUserMessage } from "~/lib/api-error";
import { formatDiagnosticDetail, useShowErrorDetails } from "~/lib/error-details-preference";
import { localGameReadsEnabled } from "~/lib/api/transport";
import { accountDataApi, downloadAccountExport } from "~/lib/api/account-data";
import { avatarTaskErrorMessage } from "~/lib/avatar-task-errors";
import { creditNumber, isZeroCredit } from "~/lib/usage-format";
import {
  createAccountSessionKey,
  selectCurrentAuthSessionId,
} from "~/lib/account-scope";
import { cn } from "~/lib/utils";
import { useAuthStore } from "~/stores/authStore";


function formatTaskFeeCredits(feeCredits?: string | null): string {
  if (feeCredits == null) return "待核对";
  try {
    if (isZeroCredit(feeCredits)) return "0 credits";
    const truncated = creditNumber(feeCredits);
    if (truncated.startsWith("-")) return "待核对";
    if (truncated === "0") return "＜0.01 credits";
    return `${truncated} credits`;
  } catch {
    return "待核对";
  }
}

const EMPTY_REPORT: TaskCenterReport = {
  tasks: [],
  active_count: 0,
  failed_count: 0,
  has_more: false,
};

const TASK_FILTERS = [
  { value: "all", label: "全部类型" },
  { value: "workshop", label: "角色工坊" },
  { value: "avatar", label: "角色头像" },
  { value: "embedding", label: "记忆整理" },
  { value: "relationship", label: "关系调整" },
  { value: "chat_reply", label: "聊天回复" },
] as const;
const LOCAL_TASK_FILTERS = [
  ...TASK_FILTERS,
  { value: "schedule", label: "日程" },
  { value: "life", label: "生活演算" },
  { value: "diary", label: "日记" },
  { value: "contact", label: "主动联系" },
  { value: "export_data", label: "导出账号数据" },
  { value: "delete_account", label: "注销账号" },
] as const;

const STATUS_STYLE = {
  queued: "border-border/70 bg-muted/55 text-muted-foreground",
  working: "border-primary/25 bg-primary/10 text-primary",
  cancelling: "border-border/70 bg-muted/55 text-muted-foreground",
  succeeded: "border-[var(--t2-ink)] bg-[var(--t2-ink)] text-[var(--t2-on-ink)]",
  failed: "border-destructive/25 bg-destructive/10 text-destructive",
  cancelled: "border-border/70 bg-muted/55 text-muted-foreground",
} as const;


export default function TasksPage() {
  const [taskType, setTaskType] = useState<TaskCenterFilter>("all");
  const [history, setHistory] = useState<{ sessionKey: string; cursors: (string | undefined)[]; index: number }>({ sessionKey: "", cursors: [undefined], index: 0 });
  const config = useAppConfig();
  const accountId = useAuthStore((state) => state.user?.user_id || "");
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const sessionKey = createAccountSessionKey({
    backendPath: config.backendPath,
    accountId,
    sessionId,
  });
  const index = history.sessionKey === sessionKey ? history.index : 0;
  const cursor = history.sessionKey === sessionKey ? history.cursors[index] : undefined;
  const scrollPositions = useRef<Record<string, number>>({});
  if (!sessionKey) return null;
  return (
    <ScopedTasksPage
      key={`${sessionKey}:${taskType}:${cursor ?? "recent"}`}
      backendPath={config.backendPath}
      sessionId={sessionId}
      sessionKey={sessionKey}
      taskType={taskType}
      onTaskTypeChange={type => { setHistory({ sessionKey, cursors: [undefined], index: 0 }); scrollPositions.current = {}; setTaskType(type); }}
      cursor={cursor}
      windowIndex={index}
      initialScrollTop={scrollPositions.current[`${sessionKey}:${taskType}:${cursor ?? "recent"}`] || 0}
      onScrollPosition={top => { scrollPositions.current[`${sessionKey}:${taskType}:${cursor ?? "recent"}`] = top; }}
      onPrevious={() => setHistory(previous => ({ ...previous, index: Math.max(0, previous.index - 1) }))}
      onCursorChange={next => setHistory(previous => next ? { sessionKey, cursors: [...(previous.sessionKey === sessionKey ? previous.cursors.slice(0, index + 1) : [undefined]), next], index: index + 1 } : { sessionKey, cursors: [undefined], index: 0 })}
    />
  );
}


function ScopedTasksPage({
  backendPath,
  sessionId,
  sessionKey,
  taskType,
  onTaskTypeChange,
  cursor,
  onCursorChange,
  windowIndex, initialScrollTop, onScrollPosition, onPrevious,
}: {
  backendPath: string;
  sessionId: string;
  sessionKey: string;
  taskType: TaskCenterFilter;
  onTaskTypeChange: (taskType: TaskCenterFilter) => void;
  windowIndex: number;
  initialScrollTop: number;
  onScrollPosition: (top: number) => void;
  onPrevious: () => void;
  cursor?: string;
  onCursorChange: (cursor?: string) => void;
}) {
  const navigate = useSceneNavigate();
  const access = useAccess();
  const displayTimezone = useAuthStore(state => state.user?.display_timezone || state.user?.user_timezone || "Asia/Shanghai");
  const [report, setReport] = useState<TaskCenterReport>(EMPTY_REPORT);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const { notice, showNotice, showError, clearNotice } = useT2Notice();
  const [actingTaskId, setActingTaskId] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const restoredScroll = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);
  const generationRef = useRef(0);
  const sessionKeyRef = useRef(sessionKey);
  sessionKeyRef.current = sessionKey;
  useEffect(() => {
    if (!loading && !restoredScroll.current && listRef.current) {
      listRef.current.scrollTop = initialScrollTop;
      restoredScroll.current = true;
    }
  }, [loading, initialScrollTop]);

  const loadReport = useCallback(async (initial = false) => {
    const generation = ++generationRef.current;
    const requestSessionKey = sessionKey;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    if (initial) setLoading(true);
    else setRefreshing(true);
    try {
      const next = await taskCenterApi.fetchReport({
        expectedSessionId: sessionId,
        signal: controller.signal,
      }, backendPath, taskType, cursor);
      if (controller.signal.aborted) return;
      if (generation !== generationRef.current) return;
      if (requestSessionKey !== sessionKeyRef.current) return;
      setReport(next);
      setError("");
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (generation !== generationRef.current) return;
      if (requestSessionKey !== sessionKeyRef.current) return;
      const message = errorUserMessage(reason, "任务状态暂时无法读取");
      setError(message); showError(message, errorDiagnosticDetail(reason));
    } finally {
      if (
        !controller.signal.aborted
        && generation === generationRef.current
        && requestSessionKey === sessionKeyRef.current
      ) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [backendPath, sessionId, sessionKey, taskType, cursor, showError]);

  useEffect(() => {
    void loadReport(true);
    return () => {
      generationRef.current += 1;
      controllerRef.current?.abort();
    };
  }, [loadReport]);

  useEffect(() => {
    const delay = taskRefreshDelay(report) ?? (localGameReadsEnabled() ? 20_000 : null);
    if (loading || delay === null || actingTaskId) return;
    const timer = window.setTimeout(() => void loadReport(false), delay);
    return () => window.clearTimeout(timer);
  }, [loadReport, report, actingTaskId, loading]);

  async function openMemory(task: TaskCenterItem, item?: TaskMemoryTraceItem) {
    const destination = item?.locator?.destination || task.destination;
    if (actingTaskId || !destination || !access.canVisit(destination)) return;
    const generation = generationRef.current;
    setActingTaskId(task.task_id);
    try {
      if (generation !== generationRef.current || selectCurrentAuthSessionId(useAuthStore.getState()) !== sessionId) return;
      navigate(destination);
    } catch (reason) {
      showError(errorUserMessage(reason, "无法打开该角色的记忆，请重试"), errorDiagnosticDetail(reason));
      throw reason;
    } finally { setActingTaskId(""); }
  }

  async function runRecovery(task: TaskCenterItem) {
    const accountTask = task.task_type === "export_data" || task.task_type === "delete_account";
    if (actingTaskId || selectCurrentAuthSessionId(useAuthStore.getState()) !== sessionId) return;
    if ((!accountTask && !access.can("tasks.manage")) || (!task.can_cancel && !task.can_retry && !(task.task_type === "export_data" && task.download_url))) return;
    setActingTaskId(task.task_id);
    try {
      const scope = { expectedSessionId: sessionId };
      if (accountTask) {
        if (task.task_type === "export_data" && task.download_url) {
          await downloadAccountExport(task.download_url, backendPath, true, sessionId);
        } else if (task.can_cancel) {
          await accountDataApi.cancel(task.task_id, backendPath, scope);
          showNotice("已撤销注销");
        } else {
          await accountDataApi.retry({ task_id: task.task_id, op: task.task_type === "export_data" ? "export_data" : "delete_account" }, backendPath, scope);
          showNotice("已重新提交");
        }
      } else if (task.can_cancel) {
        if (task.task_type === "avatar") {
          const receipt = await taskCenterApi.cancelAvatar(task.task_id, scope, backendPath);
          showNotice(receipt.status_message);
        } else {
          await taskCenterApi.cancelWorkshop(task.task_id, scope, backendPath);
          showNotice("已发送取消请求");
        }
      } else if (task.task_type === "embedding") {
        await taskCenterApi.retryEmbedding(task.task_id, scope, backendPath);
        showNotice("已重新排队整理记忆");
      } else {
        const retried = await taskCenterApi.retryAvatar(task.task_id, scope, backendPath);
        rememberStartedAvatarTask(retried.task_id);
        showNotice("已重新开始头像生成");
      }
      await loadReport(false);
    } catch (reason) {
      showError(errorUserMessage(reason, accountTask ? "操作未完成，请重试" : task.can_cancel ? "取消任务失败" : "重新生成失败"), errorDiagnosticDetail(reason));
    } finally {
      setActingTaskId("");
    }
  }

  return (
    <section className="tasks-workspace" aria-label="后台任务">
      <h1 className="sr-only">任务</h1>
      {report.cloud_sync_stale && <p role="status" className="task-record-summary">暂时无法同步，已显示本机和上次同步的记录。</p>}
      <T2Toast message={notice.message} detail={notice.detail} tone={notice.tone} onDismiss={clearNotice} />
      <div className="tasks-toolbar">
        <div className="tasks-filter"><ListFilter aria-hidden="true" className="size-4" />
          <T2Select<TaskCenterFilter> aria-label="任务类型" value={taskType} options={localGameReadsEnabled()
            ? LOCAL_TASK_FILTERS : TASK_FILTERS}
            onValueChange={onTaskTypeChange} disabled={Boolean(actingTaskId)} />
        </div>
        <div className="tasks-meta-actions">
          <div className="tasks-counts" aria-label="当前筛选统计"><span>进行中 <strong>{loading ? "—" : report.active_count}</strong></span><span>未完成 <strong>{loading ? "—" : report.failed_count}</strong></span></div>
          <T2Button variant="ghost" size="icon" aria-label="刷新任务" disabled={refreshing || loading || Boolean(actingTaskId)} onClick={() => void loadReport(false)}>
            <RefreshCw className={cn("size-4", refreshing && "animate-spin")} aria-hidden="true" />
          </T2Button>
          <T2ContextPanel label="说明" title="后台任务"><p>这里显示角色创建、头像生成、记忆整理等后台任务的进度与历史记录。</p><p>按类型读取历史，每批独立加载。统计只包含已加载的任务。</p><p>历史失败与后续成功分别保留，打开记录不会自动重新生成。</p></T2ContextPanel>
        </div>
      </div>
      <div ref={listRef} className="tasks-scroll soft-scrollbar" tabIndex={0} aria-label="任务记录" onScroll={event => onScrollPosition(event.currentTarget.scrollTop)}>
        <SceneReady state={error ? "error" : loading ? "pending" : report.tasks.length ? "ready" : "empty"} />
        <PageShell loading={loading} variant="list">
          {report.tasks.length === 0 ? (
            <div className="t2-empty grid min-h-64 place-items-center p-8 text-center">
              <div>
                <CircleCheckBig className="mx-auto size-9 text-primary/75" />
                <h2 className="mt-4 font-display text-xl">{error ? "任务列表尚未读取" : report.has_more ? "这一批没有可显示的任务" : taskType === "chat_reply" ? "暂无未完成回复" : taskType === "all" ? "暂时没有后台任务" : "该类型暂时没有任务"}</h2>
                {error || report.has_more ? <p className="mt-2 text-sm text-muted-foreground">
                  {error ? "请刷新重试。" : "可继续查看更早记录。"}
                </p> : null}
              </div>
            </div>
          ) : (
            <div className="tasks-list">
              {report.tasks.map((task) => (
                <TaskCard
                  key={`${task.task_type}:${task.task_id}`}
                  task={task}
                  displayTimezone={displayTimezone}
                  acting={Boolean(actingTaskId)}
                  onRecover={() => void runRecovery(task)}
                  onOpenMemory={(item) => openMemory(task, item)}
                />
              ))}

            </div>
          )}
        </PageShell>
      </div>
      <nav aria-label="任务历史" className="tasks-pager">
        <span className="tasks-window-label">第 {windowIndex + 1} 批 <span>· {loading ? "读取中" : `${report.tasks.length} 条${error ? " · 待读取确认" : ""}`}</span></span>
        <div className="tasks-page-actions">
          {cursor ? <T2Button variant="ghost" disabled={loading || refreshing || Boolean(actingTaskId)} onClick={() => onCursorChange(undefined)}>返回最近任务</T2Button> : null}
          <T2Button variant="ghost" size="icon" aria-label="上一批任务" disabled={!cursor || loading || refreshing || Boolean(actingTaskId)} onClick={onPrevious}><ChevronLeft className="size-4" aria-hidden="true" /></T2Button>
          <T2Button variant="outline" disabled={!report.has_more || !report.next_cursor || loading || refreshing || Boolean(actingTaskId)} onClick={() => onCursorChange(report.next_cursor ?? undefined)} aria-label="查看更早任务">更早<ChevronRight className="size-4" aria-hidden="true" /></T2Button>
        </div>
      </nav>
    </section>
  );
}


function TaskCard({
  task,
  displayTimezone,
  acting,
  onRecover,
  onOpenMemory,
}: {
  task: TaskCenterItem;
  displayTimezone: string;
  acting: boolean;
  onRecover: () => void;
  onOpenMemory: (item?: TaskMemoryTraceItem) => Promise<void>;
}) {
  const access = useAccess();
  const [showErrorDetails] = useShowErrorDetails();
  const accountTask = task.task_type === "export_data" || task.task_type === "delete_account";
  const taskDiagnostic = task.status === "failed"
    ? (task.error_detail?.trim() || formatDiagnosticDetail({ errorCode: task.error_code }))
    : null;
  const destination = accountTask ? "/profile" : task.destination;
  const Icon = task.task_type === "avatar"
    ? ImageIcon
    : task.task_type === "embedding"
      ? BrainCircuit
      : task.task_type === "chat_reply"
        ? MessageCircleWarning
      : task.task_type === "relationship"
        ? HeartHandshake
        : Sparkles;
  const progress = task.progress_percentage;
  return (
    <article className="task-record" data-status={task.status}>
      <span className="task-record-icon">
        <Icon className="size-5" aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="task-record-title">{task.title}</h2>
          <Badge variant="outline" className={STATUS_STYLE[task.status]}>
            {task.status === "working" ? <LoaderCircle className="animate-spin" /> : null}
            {task.status === "failed" ? <CircleX /> : null}
            {taskStatusLabel(task.status)}
          </Badge>
        </div>
        {task.task_type === "diary" && task.role_name && (
          <p className="task-record-summary">{task.role_name}{task.diary_date && ` · ${task.diary_date}`}</p>
        )}
        {task.status_message !== taskStatusLabel(task.status) && <p className="task-record-summary">{task.status_message}</p>}
        {showErrorDetails && taskDiagnostic ? (
          <p className="task-record-summary font-mono text-xs break-all opacity-80">{taskDiagnostic}</p>
        ) : null}
        {task.result_summary ? <p className="task-record-summary">{task.result_summary}</p> : null}
        <div className="task-record-time">
          <span className="inline-flex items-center gap-1.5">
            <Clock3 className="size-3.5" />
            开始：{formatTaskTime(task.started_at_ms, displayTimezone)}
          </span>
          {task.finished_at_ms !== null ? <span>结束：{formatTaskTime(task.finished_at_ms, displayTimezone)}</span> : null}
          {progress !== null && (task.status === "queued" || task.status === "working") ? (
            <div className="flex min-w-32 flex-1 items-center gap-2 md:max-w-56">
              <div
                className="h-1.5 flex-1 overflow-hidden bg-[var(--t2-line)]"
                role="progressbar"
                aria-label={`${task.title}进度`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress}
              >
                <div
                  className="h-full bg-[var(--t2-ink)] transition-[width] duration-300"
                  style={{ width: `${progress}%` }}
                />
              </div>
              <span>{progress}%</span>
            </div>
          ) : null}
        </div>
      </div>
      <div className="task-record-actions">
        {(task.task_type !== "embedding" || Boolean(task.origin)) && (
          <T2ContextPanel label="记录" title={task.title}>
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-3">
              <dt className="text-[var(--t2-muted)]">来源</dt><dd>{task.origin === "cloud" ? "账号云端" : task.origin === "other_device" ? "同账号的另一台设备" : "本机"}</dd>
              <dt className="text-[var(--t2-muted)]">状态</dt><dd>{taskStatusLabel(task.status)}</dd>
              <dt className="text-[var(--t2-muted)]">开始</dt><dd>{formatTaskTime(task.started_at_ms, displayTimezone)}</dd>
              {task.finished_at_ms !== null && <><dt className="text-[var(--t2-muted)]">结束</dt><dd>{formatTaskTime(task.finished_at_ms, displayTimezone)}</dd></>}
              {task.task_type === "diary" && (
                <>
                  {task.role_name && <><dt className="text-[var(--t2-muted)]">角色</dt><dd>{task.role_name}</dd></>}
                  {task.diary_date && <><dt className="text-[var(--t2-muted)]">日记日期</dt><dd>{task.diary_date}</dd></>}
                </>
              )}
              {task.task_type === "avatar" && task.origin === "cloud" && (
                <>
                  <dt className="text-[var(--t2-muted)]">生成请求</dt>
                  <dd>{task.dispatch_state === "sent" ? "已发出" : task.dispatch_state === "not_sent" ? "未发出" : "确认中"}</dd>
                  <dt className="text-[var(--t2-muted)]">费用</dt>
                  <dd>{formatTaskFeeCredits(task.fee_credits)}</dd>
                </>
              )}
            </dl>
            {task.task_type === "avatar" && task.status === "failed" && task.error_code && (
              <section className="space-y-2 border-t border-[var(--t2-border)] pt-4">
                <h4 className="font-medium">失败原因</h4>
                <p>{avatarTaskErrorMessage({ error_code: task.error_code })}</p>
              </section>
            )}
            {task.error_message && <p>{task.error_message}</p>}
            {task.status_message && <p>{task.status_message}</p>}
            {showErrorDetails && taskDiagnostic && (
              <section className="space-y-1 border-t border-[var(--t2-border)] pt-3">
                <h4 className="text-xs font-medium text-[var(--t2-muted)]">错误详情</h4>
                <code className="block break-all rounded-[4px] bg-[var(--t2-surface-soft)] px-2.5 py-1.5 font-mono text-xs text-[var(--t2-ink)]">
                  {taskDiagnostic}
                </code>
              </section>
            )}
            {task.result_summary && task.result_summary !== task.status_message && <p>{task.result_summary}</p>}
          </T2ContextPanel>
        )}
        {((task.can_cancel || task.can_retry) && (accountTask || access.can("tasks.manage"))) || (task.task_type === "export_data" && task.download_url) ? (
          <T2Button
            type="button"
            variant={task.can_retry ? "default" : "outline"}
            size="sm"
            disabled={acting}
            onClick={onRecover}
          >
            {acting ? "处理中" : taskActionLabel(task)}
          </T2Button>
        ) : task.task_type === "embedding" && !task.origin && (access.can("memories.view") || access.can("diary.view")) ? (
          <TaskMemoryDetails task={task} onLocate={onOpenMemory} />
        ) : destination && access.canVisit(destination) ? (
          <T2Button asChild variant="outline" size="sm">
            <Link to={destination}>{taskActionLabel(task)}</Link>
          </T2Button>
        ) : null}
      </div>
    </article>
  );
}
