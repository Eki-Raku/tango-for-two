// 工坊任务终态处置 hook（自 WorkshopShell.tsx 顺序保真迁出）。
//
// 职责：消费 useWorkshopTask 的终态信封 —— failed 先报错、cancelled 静默，
// succeeded 按 pendingIntent 分派 profile/memory/field 三类结果回写 draft；
//并在用户本地取消时立即收起遮罩，不等后端到达终态。仅通过入参读写 Shell
// 状态，不自行创建状态；搬移保持原分支顺序（failed 判定必须先于 intent
// 分派，这是契约测试锁定的行为）。
import { canApplyFieldRegeneration } from "../fieldRegenerationSnapshot";
import { appendMemoryResult } from "../appendMemoryResult";
import { replaceFieldWarnings } from "../profileWarnings";
import { useEffect } from "react";
import type { RefObject } from "react";

import { normalizeFieldOutcomes } from "../draftStore";
import { resolveWorkshopError, type ResolvedError } from "../errorMessages";
import { emptyStep3State } from "../workshopDraftReset";
import { projectWorkshopProfile } from "../workshopProfileResult";
import {
  FIELD_ORDER,
  type FieldKey,
  type FieldRegenerationData,
  type MemoryCandidatesData,
  type ProfileCandidatesData,
  type WorkshopDraft,
  type WorkshopTaskIntent,
} from "../types";
import type { UseWorkshopTaskReturn } from "./useWorkshopTask";

/** 下一个任务终态应当执行的动作；同一时刻只允许一个在途意图。 */
export type WorkshopPendingIntent = WorkshopTaskIntent | null;

type UseWorkshopTaskOutcomeArgs = {
  task: UseWorkshopTaskReturn;
  draftRef: RefObject<WorkshopDraft>;
  intentRef: RefObject<WorkshopPendingIntent>;
  setDraft: (next: WorkshopDraft) => void;
  setError: (error: ResolvedError | null) => void;
  setPendingIntent: (intent: WorkshopPendingIntent) => void;
};

export function useWorkshopTaskOutcome({
  task,
  draftRef,
  intentRef,
  setDraft,
  setError,
  setPendingIntent,
}: UseWorkshopTaskOutcomeArgs): void {
  // ---------- Terminal-state effect ----------
  //
  // When task.isTerminal flips true, dispatch based on intent: write the
  // result envelope into draft (profile → step1Result, memory → step3Result),
  // surface error if state==='failed', and clear the intent so the next
  // start can fire cleanly.
  useEffect(() => {
    if (task.state.localCancelRequested || (task.cancelReceipt &&
      task.cancelReceipt.taskId === draftRef.current.activeTask?.taskId)) return;
    if (!task.isTerminal) return;
    const env = task.envelope;
    if (!env) return;

    // R1: Guard task ownership first. If this terminal envelope doesn't match
    // the currently active draft task, it is an obsolete response — drop it immediately.
    const activeTaskId = draftRef.current.activeTask?.taskId;
    if (!activeTaskId || activeTaskId !== env.task_id) {
      return;
    }

    if (env.state === "failed") {
      setError(
        resolveWorkshopError(
          env.error ?? {
            status: "error",
            error_code: "WS-9000",
            error_message: "未知错误",
          },
          draftRef.current.activeTask?.intent.kind === "field",
        ),
      );
      setDraft({ ...draftRef.current, activeTask: null });
      setPendingIntent(null);
      task.reset();
      return;
    }

    const intent = intentRef.current;
    if (!intent) return;

    if (env.state === "cancelled") {
      // User cancelled — don't surface an error banner (they did this on
      // purpose). Just clear intent so the start button is live again.
      setDraft({ ...draftRef.current, activeTask: null });
      setPendingIntent(null);
      task.reset();
      return;
    }
    if (env.state !== "succeeded" || !env.result) {
      setPendingIntent(null);
      task.reset();
      return;
    }

    const currentDraft = draftRef.current;
    if (intent.kind === "profile") {
      const data = env.result.data as ProfileCandidatesData;
      const summaries = {} as Record<FieldKey, string[]>;
      for (const field of FIELD_ORDER) summaries[field] = data.summaries_by_field?.[field] ?? [];
      const profile = projectWorkshopProfile(data, intent.input, {
        summaries, warnings: env.warnings, sourceTaskId: env.task_id,
      });
      setDraft({
        ...currentDraft,
        name: intent.input.name,
        sourceWork: intent.input.sourceWork,
        immersion: intent.input.immersion,
        ...profile,
        activeTask: null,
        step1Result: { ...profile.step1Result, stickerReferences: data.sticker_references ?? [] },
        step3Result: null,
        step3: emptyStep3State(),
        stage: 2,
      });
    } else if (intent.kind === "memory-append") {
      const data = env.result.data as MemoryCandidatesData;
      const next = appendMemoryResult(currentDraft, intent, data);
      const explanation = data.memory_candidates?.length === 0
        ? data.warnings?.find(warning => typeof warning === "string" && warning.trim()) : undefined;
      if (next === currentDraft) {
        setError(explanation ? { code: "MEMORY_SUPPLEMENT_EMPTY", message: explanation }
          : { code: "WS-3004", message: "未生成可追加的新记忆，已有内容已保留。可以重试。" });
      }
      setDraft({ ...next, activeTask: null });
    } else if (intent.kind === "memory") {
      const data = env.result.data as MemoryCandidatesData;
      const previous = currentDraft.step3Result?.memoryCandidates ?? [];
      const ids = new Set(previous.map(item => item.id));
      const contents = new Set(previous.map(item => item.content.trim()));
      const candidates = [...previous];
      for (const item of data.memory_candidates) {
        const content = item.content.trim();
        if (ids.has(item.id) || contents.has(content)) continue;
        ids.add(item.id);
        contents.add(content);
        candidates.push(item);
      }
      setDraft({
        ...currentDraft,
        activeTask: null,
        step3Result: {
          memoryCandidates: candidates,
          warnings: data.warnings ?? [],
          seedTagsInitial: data.seed_tags,
          profileHash: intent.profileHash,
        },
        step3: {
          ...currentDraft.step3,
          seedTags: currentDraft.step3Result ? currentDraft.step3.seedTags : [...data.seed_tags],
        },
        stage: 3,
      });
    } else {
      const data = env.result.data as FieldRegenerationData;
      if (intent.snapshot && !canApplyFieldRegeneration(currentDraft, intent.field, intent.snapshot, data.regeneration_revision)) {
        setDraft({ ...currentDraft, activeTask: null });
        setPendingIntent(null);
        task.reset();
        return;
      }
      const value = (data.value ?? "").trim();
      const summary = data.summary ? data.summary.trim() : value.slice(0, 120);
      const field = intent.field;
      const step1Result = currentDraft.step1Result;
      if (step1Result) {
        const isFieldSuccess =
          data.field_outcome?.state === "succeeded" &&
          !data.placeholder &&
          Boolean(value);

        if (!isFieldSuccess) {
          setError(
            resolveWorkshopError({
              status: "error",
              error_code: data.field_outcome?.reason_code || "WS-2003",
              error_message:
                data.field_outcome?.reason_message || "字段生成失败，已保留原设定",
            }, true),
          );
          const fieldOutcomes = normalizeFieldOutcomes(
            step1Result.candidatesByField,
            data.field_outcome
              ? { ...step1Result.fieldOutcomes, [field]: data.field_outcome }
              : step1Result.fieldOutcomes,
          );
          setDraft({
            ...currentDraft,
            activeTask: null,
            step1Result: {
              ...step1Result,
              fieldOutcomes,
            },
            stage: 2,
          });
        } else {
          const candidatesByField = {
            ...step1Result.candidatesByField,
            [field]: [value],
          };
          const fieldOutcomes = normalizeFieldOutcomes(
            candidatesByField,
            data.field_outcome
              ? { ...step1Result.fieldOutcomes, [field]: data.field_outcome }
              : step1Result.fieldOutcomes,
          );
          setDraft({
            ...currentDraft,
            activeTask: null,
            step1Result: {
              ...step1Result,
              candidatesByField,
              warnings: replaceFieldWarnings(step1Result.warnings, env.warnings, field),
              sourceProfileTaskId: env.task_id,
              summariesByField: {
                ...step1Result.summariesByField,
                [field]: [summary],
              },
              fieldOutcomes,
            },
            step2: {
              ...currentDraft.step2,
              cursors: { ...currentDraft.step2.cursors, [field]: 0 },
              selections: {
                ...currentDraft.step2.selections,
                [field]: { value, summary },
              },
            },
            stage: 2,
          });
        }
      }
    }
    setPendingIntent(null);
    task.reset();
    // Run only on the terminal-flip — env / intent are read via refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.isTerminal]);

  // ---------- Immediate cancel effect ----------
  //
  // When the user clicks cancel, dismiss the overlay immediately without
  // waiting for the backend to reach terminal state (the LLM HTTP call may
  // block for up to 120s). The backend will eventually transition to
  // cancelled on its own; we just don't make the user wait for it.
  useEffect(() => {
    const receiptStopsActiveTask = task.cancelReceipt &&
      task.cancelReceipt.taskId === draftRef.current.activeTask?.taskId;
    if (!task.state.localCancelRequested && !receiptStopsActiveTask) return;
    setDraft({ ...draftRef.current, activeTask: null });
    setPendingIntent(null);
    task.reset({ preserveCancelReceipt: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.state.localCancelRequested, task.cancelReceipt?.taskId]);
}
