/**
 * Pure reducer + view-model helpers for the workshop task lifecycle.
 *
 * The hook (useWorkshopTask, Commit 13) owns side effects (timers, fetches);
 * this module owns the state machine. Keeping it pure makes the unit tests
 * deterministic and the dataflow easy to reason about — no hidden timers,
 * no React reflow, no state torn between the ref and the renderer.
 *
 * State shape:
 *   - envelope: latest TaskEnvelope received from the server (null until first poll)
 *   - taskId / kind: copied from the create response so the hook can build
 *     subsequent URLs without consulting the envelope (cancel before first poll)
 *   - localCancelRequested / localSkipRequested: optimistic flags set the
 *     instant the user clicks the button. The server response that follows
 *     will overwrite the envelope, so these only matter during the
 *     poll-tick gap.
 *   - consecutivePollErrors: drives the backoff schedule (see pollDelayMs).
 *
 * Actions:
 *   INIT(taskId, kind)  fresh task created — clears prior state
 *   POLL_OK(envelope)    successful poll — overwrites envelope, resets error counter
 *   POLL_ERR             network/HTTP failure — bumps consecutivePollErrors
 *   CANCEL_REQUESTED     button clicked, request not yet sent
 *   SKIP_SEARCH_REQUESTED  same shape, different intent
 *   RESET                back to initial state (when leaving the screen)
 */
import type {
  ShardEnvelope,
  TaskEnvelope,
  TaskKind,
  TaskState,
} from "./types";

export type TaskAction =
  | { type: "START_REQUESTED"; ticket: number; kind: TaskKind }
  | { type: "RESUME_REQUESTED"; ticket: number; taskId: string; kind: TaskKind }
  | {
      type: "INIT";
      taskId: string;
      kind: TaskKind;
      ticket?: number;
    }
  | { type: "POLL_OK"; envelope: TaskEnvelope; ticket?: number }
  | { type: "POLL_ERR"; ticket?: number; message?: string; authorizationError?: boolean }
  | { type: "CANCEL_REQUESTED" }
  | { type: "SKIP_SEARCH_REQUESTED" }
  | { type: "SKIP_SEARCH_FAILED"; taskId: string; ticket: number }
  | { type: "RESET"; ticket?: number };

export type WorkshopTaskState = {
  taskId: string | null;
  kind: TaskKind | null;
  envelope: TaskEnvelope | null;
  localCancelRequested: boolean;
  localSkipRequested: boolean;
  consecutivePollErrors: number;
  pollProblem: string | null;
  ticket: number;
  isStarting: boolean;
  isResuming: boolean;
};

export const initialTaskState: WorkshopTaskState = {
  taskId: null,
  kind: null,
  envelope: null,
  localCancelRequested: false,
  localSkipRequested: false,
  consecutivePollErrors: 0,
  pollProblem: null,
  ticket: 0,
  isStarting: false,
  isResuming: false,
};

const TERMINAL_STATES: ReadonlySet<TaskState> = new Set([
  "succeeded",
  "failed",
  "cancelled",
]);

export function isTerminal(state: TaskState | null | undefined): boolean {
  return state ? TERMINAL_STATES.has(state) : false;
}

export function workshopTaskReducer(
  state: WorkshopTaskState,
  action: TaskAction,
): WorkshopTaskState {
  switch (action.type) {
    case "START_REQUESTED":
      if (action.ticket < state.ticket) {
        return state;
      }
      return {
        ...initialTaskState,
        ticket: action.ticket,
        kind: action.kind,
        isStarting: true,
      };
    case "RESUME_REQUESTED":
      if (action.ticket < state.ticket) {
        return state;
      }
      return {
        ...initialTaskState,
        ticket: action.ticket,
        taskId: action.taskId,
        kind: action.kind,
        isResuming: true,
      };
    case "INIT":
      if (action.ticket !== undefined && action.ticket !== state.ticket) {
        return state;
      }
      return {
        ...initialTaskState,
        ticket: action.ticket ?? state.ticket,
        taskId: action.taskId,
        kind: action.kind,
      };
    case "POLL_OK":
      if (action.ticket !== undefined && action.ticket !== state.ticket) {
        return state;
      }
      // If the state has no taskId (e.g. after RESET or cancel) or the envelope's
      // task_id doesn't match our active taskId, it's a stale response — drop it.
      if (!state.taskId || action.envelope.task_id !== state.taskId) {
        return state;
      }
      return {
        ...state,
        envelope: action.envelope,
        consecutivePollErrors: 0,
        pollProblem: null,
        isStarting: false,
        isResuming: false,
        // Once the server has acknowledged cancel (state=cancelling/cancelled),
        // clear the local flag — the envelope is now the source of truth.
        localCancelRequested:
          state.localCancelRequested &&
          action.envelope.state !== "cancelling" &&
          action.envelope.state !== "cancelled",
        // skip-search ack: once the phase moves past search or the task
        // terminates, the skip flag is no longer relevant.
        localSkipRequested:
          state.localSkipRequested && action.envelope.phase === "search" && !isTerminal(action.envelope.state),
      };
    case "POLL_ERR":
      if (action.ticket !== undefined && action.ticket !== state.ticket) {
        return state;
      }
      return {
        ...state,
        isStarting: false,
        isResuming: false,
        consecutivePollErrors: state.consecutivePollErrors + 1,
        pollProblem: action.authorizationError || state.consecutivePollErrors >= 2
          ? action.message || "暂时无法读取任务进度。" : null,
      };
    case "CANCEL_REQUESTED":
      return { ...state, localCancelRequested: true };
    case "SKIP_SEARCH_REQUESTED":
      return { ...state, localSkipRequested: true };
    case "SKIP_SEARCH_FAILED":
      if (state.taskId !== action.taskId || state.ticket !== action.ticket) return state;
      return { ...state, localSkipRequested: false };
    case "RESET":
      if (action.ticket !== undefined && action.ticket < state.ticket) {
        return state;
      }
      return {
        ...initialTaskState,
        ticket: action.ticket ?? state.ticket,
      };
    default:
      return state;
  }
}

// ---------- View-model derivation ----------

/**
 * Effective state for the UI, taking optimistic local flags into account.
 *
 * Why this exists: the user clicks Cancel; we want the button to flip to
 * "正在取消..." instantly even before the server responds. The envelope
 * still says "running" until the next poll lands, so the raw envelope.state
 * is wrong for one tick. Composing local flags on top fixes that.
 */
export function effectiveTaskState(state: WorkshopTaskState): TaskState | null {
  const env = state.envelope;
  if (!env) return null;
  if (state.localCancelRequested && env.state === "running") return "cancelling";
  return env.state;
}

/**
 * Cancel button shape: enabled until the task has terminally finished, but
 * disabled while a cancel is already in flight (server-acked or local).
 */
export function isCancelEnabled(state: WorkshopTaskState): boolean {
  const env = state.envelope;
  if (!env) return true;  // Pre-first-poll: trust local intent — cancel before it even starts is fine.
  if (isTerminal(env.state)) return false;
  if (env.state === "cancelling") return false;
  if (state.localCancelRequested) return false;
  return true;
}

/**
 * Skip-search is available only during the server's explicit search phase.
 * Pending fields alone do not prove an upstream search is still running.
 */
export function isSkipSearchVisible(state: WorkshopTaskState): boolean {
  if (state.kind !== "profile") return false;
  const env = state.envelope;
  if (!env) return false;
  if (env.phase !== "search") return false;
  if (isTerminal(env.state) || env.state === "cancelling" || state.localCancelRequested) return false;
  return env.shards.every((s: ShardEnvelope) => s.state === "pending" || s.state === "skipped");
}

export function isSkipSearchEnabled(state: WorkshopTaskState): boolean {
  if (!isSkipSearchVisible(state)) return false;
  if (state.localSkipRequested) return false;
  return true;
}

/**
 * Polling cadence with bounded backoff.
 *
 * Steady state: 1Hz (matches the 60/min task_poll rate-limit class with
 * burst 20, leaving plenty of margin for retries and multi-tab).
 * Errors:       2s, 4s, 8s, … capped at 16s (consecutivePollErrors clamped).
 *
 * Pattern is exponential because consecutive errors usually mean the server
 * is overloaded or the user lost network — both want backpressure, not the
 * default 1Hz hammering.
 */
export function pollDelayMs(state: WorkshopTaskState): number {
  if (state.consecutivePollErrors === 0) return 1000;
  const exp = Math.min(state.consecutivePollErrors, 4); // cap at 16s
  return 1000 * 2 ** exp;
}

/**
 * Should the hook fire another poll given the current state?
 *
 * - No envelope yet → poll (initial fetch)
 * - Terminal state → stop polling
 * - Otherwise → keep polling
 */
export function shouldPoll(state: WorkshopTaskState): boolean {
  if (!state.taskId || state.pollProblem || state.isResuming) return false;
  const env = state.envelope;
  if (!env) return true;
  return !isTerminal(env.state);
}

const PROFILE_PREPARE_WEIGHT = 8;
const PROFILE_SHARD_WEIGHTS: Readonly<Record<string, number>> = {
  appearance: 24,
  background: 15,
  speech_pattern: 14,
  world_setting: 14,
  extra_rules: 13,
  personality: 12,
};
const RUNNING_SHARD_FRACTION = 0.08;
const APPEARANCE_SUBSTAGE_FRACTIONS: Readonly<Record<string, number>> = {
  text: 0.2,
  image: 0.58,
  judge: 0.84,
};
const MEMORY_SUBSTAGE_FRACTIONS: Readonly<Record<string, number>> = {
  prepare: 0.15,
  generate: 0.45,
  retry: 0.65,
  validate: 0.82,
};

function isProfileEnvelope(state: WorkshopTaskState): boolean {
  return state.kind === "profile" || state.envelope?.kind === "profile";
}

function profileProgress(state: WorkshopTaskState): number {
  const env = state.envelope;
  if (!env) return 0;
  const activeShards = env.shards.filter((shard) => shard.state !== "skipped");
  if (activeShards.length === 1 && env.shards.length > 1) {
    const target = activeShards[0];
    if (target.state === "succeeded" || target.state === "failed") return 100;
    if (target.state !== "running") return 0;
    if (target.key === "appearance") {
      return 100 * (APPEARANCE_SUBSTAGE_FRACTIONS[target.substage ?? ""] ?? RUNNING_SHARD_FRACTION);
    }
    return 15;
  }
  const setupCredit = env.phase === "fan_out" || env.phase === "post" ? PROFILE_PREPARE_WEIGHT : 0;
  let pct = setupCredit;
  for (const shard of env.shards) {
    const weight = PROFILE_SHARD_WEIGHTS[shard.key];
    if (!weight) continue;
    if (shard.state === "succeeded" || shard.state === "failed" || shard.state === "skipped") {
      pct += weight;
      continue;
    }
    if (shard.state !== "running") continue;
    if (shard.key === "appearance") {
      pct += weight * (APPEARANCE_SUBSTAGE_FRACTIONS[shard.substage ?? ""] ?? RUNNING_SHARD_FRACTION);
    } else {
      pct += weight * RUNNING_SHARD_FRACTION;
    }
  }
  return pct;
}

function singleShardProgress(state: WorkshopTaskState): number {
  const env = state.envelope;
  if (!env) return 0;
  const shard = env.shards[0];
  if (!shard || shard.state === "pending") return 0;
  if (shard.state === "succeeded" || shard.state === "failed" || shard.state === "skipped") return 100;
  if (env.kind === "memory") {
    return 100 * (MEMORY_SUBSTAGE_FRACTIONS[shard.substage ?? ""] ?? 0.15);
  }
  return 100 * RUNNING_SHARD_FRACTION;
}

/**
 * Progress percentage 0-100 for the linear bar in WorkshopProgressOverlay.
 *
 * Profile tasks reserve a small setup share, then award weighted credit only
 * for observable work.  Starting six parallel LLM calls must not look like
 * half the task is already done.  Single-shard tasks use their server-emitted
 * sub-stages instead of an arbitrary 50% running state.
 */
export function computeProgress(state: WorkshopTaskState): number {
  const env = state.envelope;
  if (!env) return 0;
  if (isTerminal(env.state)) {
    return env.state === "succeeded" ? 100 : 0;
  }
  const shards = env.shards;
  if (!shards.length) return 0;
  const pct = isProfileEnvelope(state) ? profileProgress(state) : singleShardProgress(state);
  return Math.min(100, Math.max(0, pct));
}
