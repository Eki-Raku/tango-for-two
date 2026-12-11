import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { roleApi, type AvatarGenerationTask } from "~/lib/api";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";
import { errorUserMessage } from "~/lib/api-error";

const DEFAULT_POLL_MS = 2000;
const MAX_POLL_FAILURES = 6;
const MAX_POLL_DELAY_MS = 30000;
const STATUS_REQUEST_TIMEOUT_MS = 15000;
const AVATAR_TASK_STARTED_EVENT = "t2-avatar-task-started";
const AVATAR_TASK_WATCHED_STORAGE_KEY = "game.avatarGeneration.watchedTaskIds.v1";
const AVATAR_TASK_CONSUMED_STORAGE_KEY = "game.avatarGeneration.consumedTaskIds.v1";

export type AvatarTaskEventMemory = {
  watchedTaskIds: Set<string>;
  consumedTaskIds: Set<string>;
};

export function isAvatarTaskActive(task: Pick<AvatarGenerationTask, "state"> | undefined): boolean {
  return task?.state === "pending" || task?.state === "running";
}

export function indexAvatarTasks(tasks: AvatarGenerationTask[]): Map<number, AvatarGenerationTask> {
  return new Map(tasks.map((task) => [task.role_id, task]));
}

export function normalizeAvatarTasks(value: unknown): AvatarGenerationTask[] {
  if (!Array.isArray(value)) return [];
  return value.filter((task): task is AvatarGenerationTask => {
    if (!task || typeof task !== "object") return false;
    const candidate = task as Partial<AvatarGenerationTask>;
    return (
      typeof candidate.task_id === "string"
      && candidate.task_id.length > 0
      && typeof candidate.role_id === "number"
      && Number.isFinite(candidate.role_id)
      && ["pending", "running", "succeeded", "failed", "cancelled"].includes(candidate.state || "")
    );
  });
}

function browserLocalStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readTaskIdSet(key: string): Set<string> {
  const storage = browserLocalStorage();
  if (!storage) return new Set();
  try {
    const raw = storage.getItem(key);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string" && item.length > 0));
  } catch {
    return new Set();
  }
}

function writeTaskIdSet(key: string, taskIds: Set<string>) {
  const storage = browserLocalStorage();
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify([...taskIds].slice(-100)));
  } catch {
    // localStorage can be unavailable or full; losing this cache should not break polling.
  }
}

function loadAvatarTaskEventMemory(): AvatarTaskEventMemory {
  return {
    watchedTaskIds: readTaskIdSet(AVATAR_TASK_WATCHED_STORAGE_KEY),
    consumedTaskIds: readTaskIdSet(AVATAR_TASK_CONSUMED_STORAGE_KEY),
  };
}

function saveAvatarTaskEventMemory(memory: AvatarTaskEventMemory) {
  writeTaskIdSet(AVATAR_TASK_WATCHED_STORAGE_KEY, memory.watchedTaskIds);
  writeTaskIdSet(AVATAR_TASK_CONSUMED_STORAGE_KEY, memory.consumedTaskIds);
}

export function rememberStartedAvatarTask(taskId: string) {
  const memory = loadAvatarTaskEventMemory();
  memory.watchedTaskIds.add(taskId);
  memory.consumedTaskIds.delete(taskId);
  saveAvatarTaskEventMemory(memory);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(AVATAR_TASK_STARTED_EVENT));
}

export function collectAvatarTaskTerminalEvents<T extends Pick<AvatarGenerationTask, "task_id" | "state">>(
  tasks: T[],
  handledTaskIds: Set<string>,
  observedActiveTaskIds: Set<string>,
  memory: AvatarTaskEventMemory,
): T[] {
  const events: T[] = [];
  for (const task of tasks) {
    if (isAvatarTaskActive(task)) {
      observedActiveTaskIds.add(task.task_id);
      continue;
    }
    if (handledTaskIds.has(task.task_id) || memory.consumedTaskIds.has(task.task_id)) {
      handledTaskIds.add(task.task_id);
      memory.watchedTaskIds.delete(task.task_id);
      continue;
    }
    const shouldEmit = observedActiveTaskIds.has(task.task_id) || memory.watchedTaskIds.has(task.task_id);
    handledTaskIds.add(task.task_id);
    memory.consumedTaskIds.add(task.task_id);
    memory.watchedTaskIds.delete(task.task_id);
    if (shouldEmit) events.push(task);
  }
  return events;
}

export function collectUnhandledTerminalAvatarTasks<T extends Pick<AvatarGenerationTask, "task_id" | "state">>(
  tasks: T[],
  handledTaskIds: Set<string>,
  observedActiveTaskIds: Set<string>,
): T[] {
  const memory = loadAvatarTaskEventMemory();
  const events = collectAvatarTaskTerminalEvents(tasks, handledTaskIds, observedActiveTaskIds, memory);
  saveAvatarTaskEventMemory(memory);
  return events;
}

export function useAvatarGenerationTasks(options: {
  enabled: boolean;
  roleId?: number;
  backendPath?: string;
  pollMs?: number;
}) {
  const {
    enabled,
    roleId,
    backendPath,
    pollMs = DEFAULT_POLL_MS,
  } = options;
  const captureOwner = useUiRequestOwner(roleId ?? 0, backendPath, enabled);
  const refreshGeneration = useRef(0);
  const refreshInFlight = useRef<{ owner: typeof captureOwner; generation: number; promise: Promise<AvatarGenerationTask[]>; controller: AbortController } | null>(null);
  const pollFailures = useRef(0);
  const taskOwner = useRef<typeof captureOwner | null>(null);
  const [tasks, setTasks] = useState<AvatarGenerationTask[]>([]);
  const [error, setError] = useState("");
  const [hasLoaded, setHasLoaded] = useState(false);
  const [refreshCompleted, setRefreshCompleted] = useState(0);

  const refresh = useCallback(async () => {
    if (!enabled) return [];
    if (refreshInFlight.current?.owner === captureOwner) return refreshInFlight.current.promise;
    const isCurrent = captureOwner();
    const generation = ++refreshGeneration.current;
    const controller = new AbortController();
    const deadline = window.setTimeout(() => controller.abort(), STATUS_REQUEST_TIMEOUT_MS);
    const operation = async () => {
      try {
        const payload: unknown = await roleApi.fetchAvatarGenerationStatus(roleId, backendPath, controller.signal);
        if (!Array.isArray(payload)) {
          throw new Error("画像任务状态返回格式异常");
        }
        const next = normalizeAvatarTasks(payload);
        if (!isCurrent() || generation !== refreshGeneration.current) return [];
        taskOwner.current = captureOwner;
        pollFailures.current = 0;
        setTasks(next);
        setError("");
        setHasLoaded(true);
        return next;
      } catch (err) {
        if (isCurrent() && generation === refreshGeneration.current) {
          taskOwner.current = captureOwner;
          pollFailures.current++;
          setError(`画像任务状态未同步：${errorUserMessage(err, "状态读取失败")}${pollFailures.current >= MAX_POLL_FAILURES
            ? "；状态刷新已暂停，网络恢复或返回页面后会继续检查"
            : "；暂未取得最新任务状态，将自动重试"}`);
        }
        return [];
      } finally {
        window.clearTimeout(deadline);
        if (refreshInFlight.current?.generation === generation) refreshInFlight.current = null;
        if (isCurrent() && generation === refreshGeneration.current) setRefreshCompleted(value => value + 1);
      }
    };
    const promise = operation();
    refreshInFlight.current = { owner: captureOwner, generation, promise, controller };
    return promise;
  }, [backendPath, enabled, roleId, captureOwner]);

  const start = useCallback(async (targetRoleId: number) => {
    const isCurrent = captureOwner();
    const task = await roleApi.startAvatarGeneration(targetRoleId, backendPath);
    rememberStartedAvatarTask(task.task_id);
    if (!isCurrent()) return task;
    ++refreshGeneration.current;
    refreshInFlight.current?.controller.abort();
    refreshInFlight.current = null;
    pollFailures.current = 0;
    taskOwner.current = captureOwner;
    setTasks((current) => [
      task,
      ...current.filter((item) => item.role_id !== task.role_id),
    ]);
    setError("");
    setHasLoaded(true);
    return task;
  }, [backendPath, captureOwner]);

  const visibleTasks = taskOwner.current === captureOwner ? tasks : [];
  const hasActiveTask = visibleTasks.some(isAvatarTaskActive);

  useEffect(() => {
    taskOwner.current = null;
    pollFailures.current = 0;
    setTasks([]); setHasLoaded(false); setError("");
    if (!enabled) {
      setTasks([]);
      setHasLoaded(false);
      return;
    }
    void refresh();
    const generation = refreshGeneration;
    return () => {
      const pending = refreshInFlight.current;
      if (pending?.owner === captureOwner) {
        // StrictMode 会重新挂载；先作废旧请求，避免复用取消结果并误报断连。
        ++generation.current;
        refreshInFlight.current = null;
        pending.controller.abort();
      }
    };
  }, [enabled, refresh, captureOwner]);

  useEffect(() => {
    if (!enabled || (!hasActiveTask && hasLoaded && pollFailures.current === 0) || pollFailures.current >= MAX_POLL_FAILURES
      || refreshInFlight.current?.owner === captureOwner) return;
    const delay = Math.min(pollMs * 2 ** pollFailures.current, MAX_POLL_DELAY_MS);
    const timer = window.setTimeout(() => {
      void refresh();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [enabled, hasActiveTask, hasLoaded, pollMs, refresh, refreshCompleted, tasks, captureOwner]);

  useEffect(() => {
    if (!enabled) return;
    const listener = (event: Event) => {
      pollFailures.current = 0;
      const pending = refreshInFlight.current;
      if (event.type === AVATAR_TASK_STARTED_EVENT && pending?.owner === captureOwner) {
        const isCurrent = captureOwner();
        // A different page may have created a task after this read took its snapshot.
        void pending.promise.then(() => {
          if (isCurrent() && refreshGeneration.current === pending.generation) void refresh();
        });
        return;
      }
      void refresh();
    };
    window.addEventListener(AVATAR_TASK_STARTED_EVENT, listener);
    window.addEventListener("online", listener);
    window.addEventListener("focus", listener);
    return () => {
      window.removeEventListener(AVATAR_TASK_STARTED_EVENT, listener);
      window.removeEventListener("online", listener);
      window.removeEventListener("focus", listener);
    };
  }, [enabled, refresh, captureOwner]);

  const taskByRole = useMemo(() => indexAvatarTasks(taskOwner.current === captureOwner ? tasks : []), [tasks, captureOwner]);

  return {
    tasks: visibleTasks,
    taskByRole,
    error: taskOwner.current === captureOwner ? error : "",
    hasLoaded: taskOwner.current === captureOwner && hasLoaded,
    refresh,
    start,
  };
}
