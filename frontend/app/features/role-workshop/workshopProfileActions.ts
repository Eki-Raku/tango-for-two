import type { RefObject } from "react";
import type { useAccess } from "~/features/access/AccessProvider";
import { removeAppearanceReference } from "~/components/role/appearanceReferencePackModel";
import { workshopApi } from "./api";
import { resolveWorkshopError, type ResolvedError } from "./errorMessages";
import { captureFieldRegeneration, matchesFieldRegeneration } from "./fieldRegenerationSnapshot";
import type { UseWorkshopTaskReturn } from "./hooks/useWorkshopTask";
import type { WorkshopPendingIntent } from "./hooks/useWorkshopTaskOutcome";
import type { FieldKey, VisualReference, WorkshopDraft } from "./types";

type Props = {
  accessRef: RefObject<ReturnType<typeof useAccess>>;
  aliveRef: RefObject<boolean>;
  draft: WorkshopDraft;
  draftRef: RefObject<WorkshopDraft>;
  busy: boolean;
  task: UseWorkshopTaskReturn;
  setDraft: (draft: WorkshopDraft) => unknown;
  setError: (error: ResolvedError | null) => void;
  setPendingIntent: (intent: WorkshopPendingIntent) => void;
  reportStartFailure: (message: string | null) => void;
};

/** 生成资料编辑动作；沿用本次渲染状态，并在异步返回时读取最新草稿与权限。 */
export function createWorkshopProfileActions({
  accessRef, aliveRef, draft, draftRef, busy, task, setDraft, setError, setPendingIntent, reportStartFailure,
}: Props) {
  async function regenerateField(field: FieldKey) {
    if (!accessRef.current.can("workshop.generate") || busy || !draft.step1Result) return;
    setError(null);
    const snapshot = captureFieldRegeneration(draftRef.current, field);
    const intent: WorkshopPendingIntent = { kind: "field", field, snapshot };
    setPendingIntent(intent);
    const result = await task.startProfile({
      name: draft.name,
      sourceWork: draft.sourceWork,
      immersion: draft.immersion,
      regenerateField: field,
      sourceProfileTaskId: draft.step1Result.sourceProfileTaskId,
      regenerationContext: snapshot,
    });
    if (result.taskId === null) {
      reportStartFailure(result.error);
      return;
    }
    if (!aliveRef.current || !matchesFieldRegeneration(draftRef.current, field, snapshot)) {
      if (accessRef.current.can("workshop.generate")) void workshopApi.cancelTask(result.taskId).catch(() => {});
      setPendingIntent(null);
      task.reset();
      return;
    }
    setDraft({
      ...draftRef.current,
      activeTask: { taskId: result.taskId, taskKind: "profile", intent },
    });
  }

  async function uploadAppearanceReference(file: File): Promise<VisualReference> {
    if (!accessRef.current.can("workshop.generate")) throw new Error("暂无修改权限");
    setError(null);
    const uploadDraftToken = draftRef.current.creationToken;
    const env = await workshopApi.uploadAppearanceReference(file);
    const currentDraft = draftRef.current;
    const step1Result = currentDraft.step1Result;
    if (!aliveRef.current || currentDraft.creationToken !== uploadDraftToken || !step1Result) {
      throw new Error("当前草稿已切换，请重新上传参考图");
    }
    if (env.status !== "ok") {
      const resolved = resolveWorkshopError(env);
      setError(resolved);
      throw new Error(resolved.message);
    }
    const reference = env.data.reference;
    const nextReferences = [
      ...currentDraft.referenceImages.filter((item) => item.url !== reference.url),
      reference,
    ];
    if (nextReferences.length > 3) throw new Error("最多上传 3 张参考图");
    setDraft({ ...currentDraft, referenceImages: nextReferences });
    return reference;
  }

  function deleteAppearanceReference(url: string) {
    const currentDraft = draftRef.current;
    if (!currentDraft.step1Result) return;
    setDraft({
      ...currentDraft,
      referenceImages: removeAppearanceReference(currentDraft.referenceImages, url),
    });
  }

  return { regenerateField, uploadAppearanceReference, deleteAppearanceReference };
}
