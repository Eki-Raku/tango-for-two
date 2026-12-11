import { generateCreationToken } from "./draftStore";
import type { FieldKey, WorkshopDraft } from "./types";

export type FieldRegenerationContext = { background: string; fieldValue: string; revision: string };
export type FieldRegenerationSnapshot = FieldRegenerationContext & {
  name: string; sourceWork: string; immersion: boolean; creationToken?: string;
};

/** 冻结本次背景和待替换字段，版本仅标识请求，不代表事实已核验。 */
export function captureFieldRegeneration(draft: WorkshopDraft, field: FieldKey): FieldRegenerationSnapshot {
  return { background: draft.step2.selections.background.value, fieldValue: draft.step2.selections[field].value,
    revision: generateCreationToken(), name: draft.name.trim(), sourceWork: draft.sourceWork.trim(),
    immersion: draft.immersion, creationToken: draft.creationToken };
}

/** 原文和草稿身份同时匹配才允许应用；不靠有碰撞风险的短hash判同版。 */
export function matchesFieldRegeneration(draft: WorkshopDraft, field: FieldKey, snapshot: FieldRegenerationSnapshot): boolean {
  return draft.creationToken === snapshot.creationToken && draft.name.trim() === snapshot.name
    && draft.sourceWork.trim() === snapshot.sourceWork && draft.immersion === snapshot.immersion
    && draft.step2.selections.background.value === snapshot.background
    && draft.step2.selections[field].value === snapshot.fieldValue;
}

/** 新协议结果必须回显同一版本；旧服务忽略新输入时保留原稿。 */
export function canApplyFieldRegeneration(draft: WorkshopDraft, field: FieldKey, snapshot: FieldRegenerationSnapshot, revision?: string): boolean {
  return revision === snapshot.revision && matchesFieldRegeneration(draft, field, snapshot);
}
