/**
 * Progress overlay for the workshop task model (plan §5 / Commit 14).
 *
 * Replaces CollectingOverlay's rolling-copy pattern with a real-progress
 * surface backed by useWorkshopTask. Renders:
 *   - Title (one word, function name)
 *   - Linear progress bar (0-100% from computeProgress)
 *   - Per-shard checklist (icons + Chinese labels)
 *   - Elapsed timer
 *   - Optional nudge line (soft at 30s, actionable at 60s)
 *   - Cancel button (always visible while non-terminal)
 *   - Skip-search button (only profile + phase=search)
 *
 * The component is a thin render shell — copy + nudges live in
 * progressOverlayCopy.ts, the state machine lives in useWorkshopTaskReducer.ts.
 *
 * Visibility: only renders when an envelope exists AND is non-terminal.
 * Terminal states are handled by the parent (Step1/Step3 continues to next
 * stage, error banner, etc.).
 */
import { useEffect, useMemo, useState } from "react";

import { T2Button } from "~/components/ui/t2-button";

import {
  formatElapsed,
  getOverlayCopy,
  getWaitingTips,
  shardLabel,
  shardSubstageLabel,
  type WorkshopWaitingTip,
} from "../progressOverlayCopy";
import type { ShardState, TaskEnvelope, TaskKind } from "../types";

type Props = {
  envelope: TaskEnvelope | null;
  field?: string;
  waitingTips?: readonly WorkshopWaitingTip[];
  /** True if the user clicked cancel optimistically (before server ack). */
  cancelling: boolean;
  /** True iff non-terminal AND profile task AND in search phase. */
  skipSearchVisible: boolean;
  /** False right after user clicked, before next poll lands. */
  cancelEnabled: boolean;
  skipSearchEnabled: boolean;
  /** Computed progress percentage 0-100. */
  progressPct: number;
  onCancel: () => void;
  onSkipSearch: () => void;
};

export default function WorkshopProgressOverlay(props: Props) {
  const { envelope } = props;

  // Mirror clock so the timer + nudge thresholds advance even when no poll
  // arrives (envelope.elapsed_ms only updates on poll). 1Hz tick is fine —
  // we're not animating.
  const [now, setNow] = useState(() => Date.now());
  const [tipIndex, setTipIndex] = useState(0);
  const [hoverPaused, setHoverPaused] = useState(false);
  const [focusPaused, setFocusPaused] = useState(false);
  const [manualAnnouncement, setManualAnnouncement] = useState("");
  const [reducedMotion, setReducedMotion] = useState(false);
  const tipsPaused = hoverPaused || focusPaused;
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReducedMotion(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  const taskId = envelope?.task_id ?? "";
  const envelopeKind = (envelope?.kind ?? "profile") as TaskKind;
  const envelopePhase = envelope?.phase ?? null;
  const envelopeState = envelope?.state ?? null;
  const isActiveOverlay = Boolean(
    envelope &&
    envelopeState !== "succeeded" &&
    envelopeState !== "failed" &&
    envelopeState !== "cancelled",
  );
  const tips = useMemo(
    () => getWaitingTips({
      kind: envelopeKind,
      phase: envelopePhase,
      field: props.field,
      tips: props.waitingTips,
      seed: taskId,
    }),
    [envelopeKind, envelopePhase, props.field, props.waitingTips, taskId],
  );
  useEffect(() => {
    setTipIndex(0);
    setManualAnnouncement("");
  }, [taskId, props.field]);
  useEffect(() => {
    if (!isActiveOverlay || tipsPaused || reducedMotion || tips.length <= 1) return;
    const id = setInterval(() => {
      setManualAnnouncement("");
      setTipIndex((prev) => (prev + 1) % tips.length);
    }, 6500);
    return () => clearInterval(id);
  }, [isActiveOverlay, tipsPaused, reducedMotion, tips.length, taskId, props.field]);

  if (!envelope || !isActiveOverlay) return null;
  const safeTipIndex = tips.length ? tipIndex % tips.length : 0;
  const currentTip = tips[safeTipIndex] ?? null;

  // Prefer locally-derived elapsed (now - started_at) over the envelope's
  // server-side count when started_at is known — keeps the timer smooth
  // between polls.
  const elapsedMs =
    envelope.started_at_ms != null
      ? Math.max(0, now - envelope.started_at_ms)
      : envelope.elapsed_ms;

  const copy = getOverlayCopy({
    kind: envelope.kind as TaskKind,
    phase: envelope.phase,
    elapsedMs,
    canSkipSearch: props.skipSearchVisible,
  });

  const title = props.cancelling
    ? "正在取消"
    : envelope.phase === "search"
      ? copy.title
      : props.field
        ? `重新生成${shardLabel(props.field)}`
        : copy.title;

  return (
    <div
      className="workshop-progress-overlay"
      role="region"
      aria-label={title}
    >
      <div className="workshop-progress-card">
        <h2 className="workshop-progress-title">{title}</h2>

        <div className="workshop-progress-scroll soft-scrollbar">
          <div className="workshop-progress-bar" aria-hidden>
            <div
              className="workshop-progress-bar-fill"
              style={{ width: `${props.progressPct.toFixed(1)}%` }}
            />
          </div>

          <ul className="workshop-progress-shard-list">
            {envelope.shards.filter(shard => !props.field || shard.key === props.field).map((shard) => {
              const substageLabel =
                shard.state === "running"
                  ? shardSubstageLabel(shard.key, shard.substage ?? null)
                  : null;
              return (
                <li
                  key={shard.key}
                  className={`workshop-progress-shard is-${shard.state}`}
                >
                  <span className="workshop-progress-shard-icon" aria-hidden>
                    {_iconFor(shard.state)}
                  </span>
                  <span className="workshop-progress-shard-label">
                    {shardLabel(shard.key)}
                    {substageLabel ? (
                      <span className="workshop-progress-shard-substage">
                        {substageLabel}
                      </span>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>

          <div className="workshop-progress-meta" role="status" aria-live="polite">
            <span className="workshop-progress-elapsed">
              {formatElapsed(elapsedMs)}
            </span>
            {!props.cancelling && envelope.state !== "cancelling" && copy.nudge ? (
              <span className="workshop-progress-nudge">{copy.nudge}</span>
            ) : null}
          </div>

          {currentTip ? (
            <aside
              className="workshop-progress-tips"
              aria-label="候场提示"
              onMouseEnter={() => setHoverPaused(true)}
              onMouseLeave={() => setHoverPaused(false)}
              onFocus={() => setFocusPaused(true)}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) {
                  setFocusPaused(false);
                }
              }}
            >
              <div className="workshop-progress-tip-body">
                <p className="workshop-progress-tip-text">{currentTip.body}</p>
              </div>
              <p className="workshop-progress-sr-only" aria-live="polite">
                {manualAnnouncement}
              </p>
              {tips.length > 1 ? (
                <div className="workshop-progress-tip-nav">
                  <T2Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="workshop-progress-tip-btn"
                    aria-label="上一条提示"
                    onClick={() => {
                      const nextIndex = (safeTipIndex - 1 + tips.length) % tips.length;
                      const nextTip = tips[nextIndex];
                      setTipIndex(nextIndex);
                      setManualAnnouncement(nextTip ? nextTip.body : "");
                    }}
                  >
                    上一条
                  </T2Button>
                  <T2Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="workshop-progress-tip-btn"
                    aria-label="下一条提示"
                    onClick={() => {
                      const nextIndex = (safeTipIndex + 1) % tips.length;
                      const nextTip = tips[nextIndex];
                      setTipIndex(nextIndex);
                      setManualAnnouncement(nextTip ? nextTip.body : "");
                    }}
                  >
                    下一条
                  </T2Button>
                </div>
              ) : null}
            </aside>
          ) : null}
        </div>

        <div className="workshop-progress-actions">
          {props.skipSearchVisible ? (
            <T2Button
              type="button"
              variant="ghost"
              className="workshop-progress-skip-button"
              onClick={props.onSkipSearch}
              disabled={!props.skipSearchEnabled}
            >
              跳过检索
            </T2Button>
          ) : null}
          <T2Button
            type="button"
            variant="ghost"
            className="workshop-progress-cancel-button"
            onClick={props.onCancel}
            disabled={!props.cancelEnabled}
          >
            取消
          </T2Button>
        </div>
      </div>
    </div>
  );
}

function _iconFor(state: ShardState): string {
  // Plain text glyphs — keep DOM simple, no SVG sprite dependency. The CSS
  // colors them by .is-<state> class so the visual differentiation isn't
  // tied to character choice.
  switch (state) {
    case "succeeded":
      return "✓";
    case "failed":
      return "!";
    case "skipped":
      return "—";
    case "running":
      return "○";
    case "pending":
    default:
      return "·";
  }
}
