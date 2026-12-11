import { useSceneNavigate } from "~/components/transition/SceneCut";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useAccess } from "~/features/access/AccessProvider";
import { taskCenterApi } from "~/lib/api/tasks";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { errorUserMessage, isApiError } from "~/lib/api-error";
import { useAuthStore } from "~/stores/authStore";
import { useRoleStore } from "~/stores/roleStore";
import { shouldPromptForDraftRestore } from "../draftStore";
import { confirmCreatedRole } from "../api";
import { resolveWorkshopError, type ResolvedError } from "../errorMessages";
import { canRestoreWorkshopCandidates, insertRestoredWorkshopCandidates, recoverWorkshopDraft,
  recoveryConflictsWithDraft, type WorkshopRecovery } from "../taskRecovery";
import { findWorkshopCreatedDestination } from "../workshopExitTarget";
import type { WorkshopActiveTask, WorkshopDraft, WorkshopTaskIntent } from "../types";
import type { UseWorkshopTaskReturn } from "./useWorkshopTask";

type Args = {
  recoveryTaskId: string;
  backendPath: string;
  draftReady: boolean;
  draftRef: RefObject<WorkshopDraft>;
  hasPersistedDraft: boolean;
  task: UseWorkshopTaskReturn;
  setDraft: (draft: WorkshopDraft) => unknown;
  resetDraft: () => void;
  setPendingIntent: (intent: WorkshopTaskIntent | null) => void;
  setError: (error: ResolvedError | null) => void;
  showCreationError: (error: unknown) => void;
  setDiscardOpen: (open: boolean) => void;
  resumeActiveTask: (active: WorkshopActiveTask) => Promise<void>;
};

/** 统一恢复任务链接、本机草稿和创建回执；所有恢复只读，不自动重新生成。 */
export function useWorkshopRestoration(args: Args) {
  const { recoveryTaskId, backendPath, draftReady, draftRef, hasPersistedDraft,
    task, setDraft, resetDraft, setPendingIntent, setError, showCreationError, setDiscardOpen, resumeActiveTask } = args;
  const navigate = useSceneNavigate();
  const access = useAccess();
  const accessRef = useRef(access);
  accessRef.current = access;
  const [loading, setLoading] = useState(Boolean(recoveryTaskId));
  const [pendingRecovery, setPendingRecovery] = useState<WorkshopRecovery | null>(null);
  const [details, setDetails] = useState<WorkshopRecovery | null>(null);
  const [restoringCandidates, setRestoringCandidates] = useState(false);
  const [candidateMessage, setCandidateMessage] = useState("");
  const restoringRequest = useRef<AbortController | null>(null);
  const [recoveryDone, setRecoveryDone] = useState(!recoveryTaskId);
  const [message, setMessage] = useState("");
  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  const [recoveryReadError, setRecoveryReadError] = useState("");
  const recoveredId = useRef("");
  const resumeHandled = useRef(false);
  const receiptHandled = useRef(false);
  const promptHandled = useRef(false);

  const acceptRecovery = (recovery: WorkshopRecovery) => {
    task.reset(); setPendingIntent(null); resumeHandled.current = false;
    const restoredDraft = recoverWorkshopDraft(draftRef.current, recovery);
    setDraft(restoredDraft);
    setPendingRecovery(null); setRecoveryDone(true); setLoading(false);
    setMessage(recovery.profile ? "草稿已恢复" : "角色名与作品已恢复，暂无可用设定");
    setError(recovery.state === "failed" && !recovery.failures?.length ? resolveWorkshopError({
      status: "error",
      error_code: recovery.error_code || "WS-9000",
      error_message: "",
      ...(recovery.error_detail ? { error_detail: recovery.error_detail } : {}),
    }, Boolean(recovery.regenerate_field && restoredDraft.step1Result)) : null);
  };

  useEffect(() => {
    if (!draftReady || !recoveryTaskId || recoveredId.current === recoveryTaskId) return;
    const controller = new AbortController();
    setLoading(true); setRecoveryDone(false);
    setDetails(null);
    setRestoringCandidates(false);
    setCandidateMessage("");
    setRecoveryReadError("");
    const sessionId = selectCurrentAuthSessionId(useAuthStore.getState());
    void taskCenterApi.fetchWorkshopRecovery(recoveryTaskId, {
      expectedSessionId: sessionId, signal: controller.signal,
    }, backendPath).then(recovery => {
      if (controller.signal.aborted) return;
      recoveredId.current = recoveryTaskId;
      if (recovery.failures?.length) setDetails(recovery);
      if (recoveryConflictsWithDraft(draftRef.current, recovery)) {
        setPendingRecovery(recovery); setLoading(false);
      } else acceptRecovery(recovery);
    }).catch(error => {
      if (controller.signal.aborted) return;
      setLoading(false); setRecoveryDone(true);
      const message = `${errorUserMessage(error, "任务进度无法恢复")}。当前草稿已保留。`;
      if (isApiError(error) && (error.httpStatus === 404 || error.errorCode === "WS-1101")) {
        recoveredId.current = recoveryTaskId;
        setError({ code: "WS-1101", message });
      } else {
        setRecoveryReadError(message);
      }
    });
    return () => controller.abort();
    // The account-session keyed shell fences this request; draftRef supplies current edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendPath, draftReady, recoveryTaskId, recoveryAttempt]);

  useEffect(() => () => {
    restoringRequest.current?.abort();
    restoringRequest.current = null;
  }, [recoveryTaskId]);

  const canRestoreCandidates = Boolean(details && !pendingRecovery && canRestoreWorkshopCandidates(draftRef.current, details)
    && details.failures?.some(failure => failure.receipt?.result_available));
  async function restoreCandidates() {
    if (!details || !canRestoreCandidates || restoringRequest.current) return;
    const sessionId = selectCurrentAuthSessionId(useAuthStore.getState());
    const controller = new AbortController();
    const token = draftRef.current.creationToken;
    restoringRequest.current = controller;
    setRestoringCandidates(true);
    setCandidateMessage("");
    try {
      const original = await taskCenterApi.restoreWorkshopCandidates(details.task_id, {
        expectedSessionId: sessionId, signal: controller.signal,
      }, backendPath);
      if (controller.signal.aborted) return;
      if (!original.memories?.memory_candidates.length) {
        setCandidateMessage("暂时无法取回可用候选。原请求和草稿已保留。");
        return;
      }
      const draft = draftRef.current;
      const restored = insertRestoredWorkshopCandidates(draft, original);
      if (draft.creationToken !== token || restored === draft) {
        setCandidateMessage("草稿已变化，请先核对设定再取回候选。");
        return;
      }
      setDraft(restored);
      setCandidateMessage("已取回原候选，可以继续选择和保存。");
    } catch {
      if (!controller.signal.aborted) setCandidateMessage("暂时无法读取原结果，请稍后再取回。");
    } finally {
      if (restoringRequest.current === controller) {
        restoringRequest.current = null;
        setRestoringCandidates(false);
      }
    }
  }

  useEffect(() => {
    if (!draftReady || !recoveryDone || resumeHandled.current) return;
    resumeHandled.current = true;
    const active = draftRef.current.activeTask;
    if (!active) return;
    setPendingIntent(active.intent);
    void resumeActiveTask(active);
  }, [draftReady, recoveryDone, draftRef, setPendingIntent, resumeActiveTask]);

  useEffect(() => {
    if (!draftReady || !recoveryDone || receiptHandled.current) return;
    receiptHandled.current = true;
    const receipt = draftRef.current.creationReceipt;
    if (!receipt) return;
    let alive = true;
    void confirmCreatedRole(receipt.characterId, backendPath).then(async () => {
      if (!alive) return;
      if (accessRef.current.canVisit("/chat")) {
        try { await useRoleStore.getState().activateRole(receipt.characterId, backendPath); }
        catch { if (alive) setMessage("角色已创建，当前角色切换失败"); return; }
      }
      if (!alive) return;
      resetDraft();
      const destination = findWorkshopCreatedDestination(accessRef.current, receipt.characterId);
      if (destination) navigate(destination, { replace: true });
      else setMessage("角色已创建");
    }).catch(reason => { if (alive) showCreationError(reason); });
    return () => { alive = false; };
  }, [backendPath, draftReady, recoveryDone, draftRef, navigate, resetDraft, showCreationError]);

  useEffect(() => {
    if (!draftReady || promptHandled.current || recoveryTaskId) return;
    promptHandled.current = true;
    if (hasPersistedDraft && shouldPromptForDraftRestore(draftRef.current)) setDiscardOpen(true);
  }, [draftReady, draftRef, hasPersistedDraft, recoveryTaskId, setDiscardOpen]);

  return { loading, pendingRecovery, details, canRestoreCandidates, restoreCandidates, restoringCandidates, candidateMessage,
    message, clearMessage: () => setMessage(""),
    recoveryReadError, retryRecovery: () => setRecoveryAttempt(attempt => attempt + 1),
    acceptRecovery: () => { if (pendingRecovery) acceptRecovery(pendingRecovery); },
    keepDraft: () => { setPendingRecovery(null); setRecoveryDone(true); } };
}
