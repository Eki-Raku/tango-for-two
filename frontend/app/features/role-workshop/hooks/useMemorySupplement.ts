import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { useAccess } from "~/features/access/AccessProvider";
import { computeProfileHash } from "../hashUtils";
import { profileFromDraft } from "../workshopCreatePayload";
import type { WorkshopDraft, WorkshopTaskIntent } from "../types";
import type { ResolvedError } from "../errorMessages";
import type { UseWorkshopTaskReturn } from "./useWorkshopTask";

type Props = {
  task: UseWorkshopTaskReturn; draftRef: RefObject<WorkshopDraft>; busy: boolean;
  setDraft: (draft: WorkshopDraft) => unknown; persist: (draft: WorkshopDraft) => unknown;
  setPendingIntent: (intent: WorkshopTaskIntent | null) => void;
  setError: (error: ResolvedError | null) => void;
};

/** 单条补充仍使用持久工坊任务；离开或资料变化时取消并围栏迟到结果。 */
export function useMemorySupplement({ task, draftRef, busy, setDraft, persist, setPendingIntent, setError }: Props) {
  const access = useAccess();
  const canGenerateRef = useRef(false);
  canGenerateRef.current = access.can("workshop.generate");
  const lock = useRef(false);
  const epoch = useRef(0);
  const [starting, setStarting] = useState(false);
  const latest = useRef({ task, setDraft, persist, setPendingIntent });
  latest.current = { task, setDraft, persist, setPendingIntent };
  const cancel = useCallback(() => {
    epoch.current += 1;
    const wasStarting = lock.current;
    lock.current = false;
    setStarting(false);
    const current = draftRef.current;
    const { task: active, setDraft: write, setPendingIntent: intent } = latest.current;
    if (current.activeTask?.intent.kind === "memory-append") {
      if (canGenerateRef.current) void active.cancel();
      const next = { ...current, activeTask: null };
      draftRef.current = next;
      write(next);
      intent(null);
      active.reset({ preserveCancelReceipt: true });
    } else if (wasStarting || active.isStarting) { intent(null); active.reset(); }
  }, [draftRef]);
  const stage = draftRef.current.stage;
  useEffect(() => {
    if (stage !== 3) cancel();
  }, [stage, cancel]);
  useEffect(() => () => {
    epoch.current += 1;
    const current = draftRef.current;
    if (current.activeTask?.intent.kind === "memory-append") {
      if (canGenerateRef.current) void latest.current.task.cancel();
      latest.current.persist({ ...current, activeTask: null });
    }
  }, [draftRef]);

  async function generate() {
    const current = draftRef.current;
    if (!canGenerateRef.current || busy || lock.current || current.stage !== 3 || !current.step3Result || !current.creationToken) return;
    lock.current = true;
    setStarting(true);
    setError(null);
    const ticket = ++epoch.current;
    const profile = profileFromDraft(current);
    const intent: WorkshopTaskIntent = { kind: "memory-append", profileHash: computeProfileHash(profile), creationToken: current.creationToken };
    setPendingIntent(intent);
    const result = await task.startMemory({ name: current.name, sourceWork: current.sourceWork, immersion: current.immersion,
      profile, single: true, existingMemories: current.step3Result.memoryCandidates.slice(-64).map(({ content }) => ({ content })) });
    if (ticket !== epoch.current) return;
    lock.current = false;
    setStarting(false);
    if (!result.taskId) {
      setPendingIntent(null);
      if (result.error !== "stale") setError({ code: "WS-9000", message: result.error || "生成启动失败，请重试" });
      return;
    }
    const next = draftRef.current;
    if (next.stage !== 3 || next.creationToken !== intent.creationToken) { if (canGenerateRef.current) void task.cancel(); cancel(); return; }
    setDraft({ ...next, activeTask: { taskId: result.taskId, taskKind: "memory", intent } });
  }
  return { generate, cancel, starting };
}
