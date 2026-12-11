/**
 * Pure async helpers used by useWorkshopTask. Pulling them out of the React
 * hook makes them deterministic and testable with a fake API client — the
 * hook becomes a small wiring shell.
 *
 * Each helper takes a `dispatch` function and an `api` object so tests can
 * inject mocks. None of these helpers consult timers; the hook owns scheduling.
 */
import { errorUserMessage, isApiError } from "~/lib/api-error";
import type { workshopApi } from "./api";
import type { TaskAction } from "./useWorkshopTaskReducer";
import type { StartMemoryInput, StartProfileInput, TaskEnvelope, TaskKind, WorkshopEnvelope } from "./types";

export type TaskApi = Pick<typeof workshopApi,
  "startProfileTask" | "startMemoryTask" | "getTask" | "cancelTask" | "skipSearch">;

export type Dispatch = (action: TaskAction) => void;

/**
 * Fetch one task envelope, dispatching POLL_OK on success or POLL_ERR on any
 * failure (HTTP, parse, error envelope). Never throws — the caller's loop
 * doesn't need a try/catch.
 *
 * If the result envelope is an error (not 'ok'), we still call POLL_ERR
 * because from the polling loop's POV, an error envelope at this stage is
 * usually transient (e.g. a rate-limit blip); the loop should retry.
 *
 * Exception: a 404 task-not-found is permanent. The caller should detect
 * this via the returned `permanentError` flag and stop polling — there's
 * no point hammering an endpoint that will never recover.
 */
export type PollOutcome = {
  ok: boolean;
  permanentError: boolean;
  authorizationError?: boolean;
  envelope: TaskEnvelope | null;
  error?: string | null;
};

const PERMANENT_ERROR_CODES = new Set(["WS-1101"]);

export function isPermanentTaskError(error: unknown): boolean {
  if (isApiError(error)) {
    return PERMANENT_ERROR_CODES.has(error.errorCode) || error.httpStatus === 404;
  }
  return false;
}

function isTaskAuthorizationError(error: unknown): boolean {
  return isApiError(error) && (error.httpStatus === 401 || error.httpStatus === 403);
}

export function pollOnce(
  api: TaskApi,
  taskId: string,
  dispatch: Dispatch,
  ticket?: number,
): Promise<PollOutcome> {
  return readTaskProgress(api, taskId, dispatch, ticket, false);
}

async function readTaskProgress(
  api: TaskApi,
  taskId: string,
  dispatch: Dispatch,
  ticket: number | undefined,
  resuming: boolean,
): Promise<PollOutcome> {
  function reportFailure(permanentError: boolean, message: string, authorizationError?: boolean): PollOutcome {
    if (resuming && permanentError) {
      dispatch({ type: "RESET", ticket });
    } else {
      dispatch({
        type: "POLL_ERR", ticket, message,
        ...(authorizationError === undefined ? {} : { authorizationError }),
      });
    }
    return {
      ok: false,
      permanentError: permanentError || authorizationError === true,
      ...(authorizationError === undefined ? {} : { authorizationError }),
      envelope: null,
      error: message,
    };
  }

  try {
    const result = await api.getTask(taskId);
    if (result.status === "ok") {
      dispatch({ type: "POLL_OK", envelope: result.data, ticket });
      return { ok: true, permanentError: false, envelope: result.data, error: null };
    }
    return reportFailure(PERMANENT_ERROR_CODES.has(result.error_code), result.error_message ?? result.error_code);
  } catch (error) {
    const permanentError = isPermanentTaskError(error);
    const authorizationError = isTaskAuthorizationError(error);
    const fallback = permanentError ? "任务不存在或已过期，请重新开始"
      : resuming ? "任务恢复失败，正在继续重试" : "任务轮询失败";
    const message = authorizationError ? "当前无法验证任务访问权限，请恢复登录或权限后重试。"
      : errorUserMessage(error, fallback);
    return reportFailure(permanentError, message, authorizationError);
  }
}

/**
 * Optimistically mark cancel locally (for instant UI response), then send
 * the request. Server response will overwrite the envelope on the next poll;
 * we don't dispatch POLL_OK here because the cancel response is racy with
 * an in-flight tick.
 */
export type CancelOutcome = { status: "accepted" | "cancelled" | "finished" | "unconfirmed" };

export async function sendCancel(
  api: TaskApi,
  taskId: string,
  dispatch: Dispatch,
): Promise<CancelOutcome> {
  dispatch({ type: "CANCEL_REQUESTED" });
  try {
    const result = await api.cancelTask(taskId);
    if (result.status !== "ok" || result.data?.task_id !== taskId) return { status: "unconfirmed" };
    if (result.data.state === "cancelling") return { status: "accepted" };
    if (result.data.state === "cancelled") return { status: "cancelled" };
    if (result.data.state === "succeeded" || result.data.state === "failed") return { status: "finished" };
    return { status: "unconfirmed" };
  } catch {
    // 本地停止等待不代表上游已取消；失败回执独立展示，不改变轮询节奏。
    return { status: "unconfirmed" };
  }
}

export async function sendSkipSearch(
  api: TaskApi,
  taskId: string,
  dispatch: Dispatch,
): Promise<string | null> {
  dispatch({ type: "SKIP_SEARCH_REQUESTED" });
  try {
    const result = await api.skipSearch(taskId);
    if (result.status === "ok" && result.data?.task_id === taskId) return null;
    return "跳过检索未确认，可以重试或继续等待";
  } catch (error) {
    return errorUserMessage(error, "跳过检索未确认，可以重试或继续等待");
  }
}

/**
 * Start a fresh task: POST /start, then dispatch INIT with the assigned
 * task id and seed the envelope so the UI doesn't flash empty.
 *
 * Returns the task id on success, null on failure (caller surfaces the error).
 */
export async function startProfile(
  api: TaskApi,
  args: StartProfileInput,
  dispatch: Dispatch,
  ticket?: number,
): Promise<{ taskId: string | null; error: string | null }> {
  return startTask(() => api.startProfileTask(args), "profile", dispatch, ticket);
}

export async function startMemory(
  api: TaskApi,
  args: StartMemoryInput,
  dispatch: Dispatch,
  ticket?: number,
): Promise<{ taskId: string | null; error: string | null }> {
  return startTask(() => api.startMemoryTask(args), "memory", dispatch, ticket);
}

/** 恢复一个已由当前账号创建的持久任务，并立即取得最新进度。 */
export async function resumeTask(
  api: TaskApi,
  taskId: string,
  kind: TaskKind,
  dispatch: Dispatch,
  ticket: number,
): Promise<{ restored: boolean; permanentError: boolean; authorizationError?: boolean; error: string | null }> {
  dispatch({ type: "RESUME_REQUESTED", ticket, taskId, kind });
  const { ok, permanentError, authorizationError, error } = await readTaskProgress(
    api, taskId, dispatch, ticket, true,
  );
  return {
    restored: ok,
    permanentError,
    ...(authorizationError === undefined ? {} : { authorizationError }),
    error: error ?? null,
  };
}

async function startTask(
  call: () => Promise<WorkshopEnvelope<TaskEnvelope>>,
  kind: TaskKind,
  dispatch: Dispatch,
  ticket?: number,
): Promise<{ taskId: string | null; error: string | null }> {
  if (ticket !== undefined) {
    dispatch({ type: "START_REQUESTED", ticket, kind });
  }
  try {
    const result = await call();
    if (result.status === "ok") {
      const env = result.data;
      dispatch({ type: "INIT", taskId: env.task_id, kind, ticket });
      // Seed envelope immediately so the progress overlay can render the
      // shard list before the first poll lands (~1s later).
      dispatch({ type: "POLL_OK", envelope: env, ticket });
      return { taskId: env.task_id, error: null };
    }
    if (ticket !== undefined) {
      dispatch({ type: "POLL_ERR", ticket });
    }
    return { taskId: null, error: result.error_message ?? result.error_code };
  } catch (e) {
    if (ticket !== undefined) {
      dispatch({ type: "POLL_ERR", ticket });
    }
    const msg = errorUserMessage(e, "任务启动失败，请稍后重试");
    return { taskId: null, error: msg };
  }
}
