// Step3 记忆候选操作 hook（自 WorkshopShell.tsx 顺序保真迁出）。
//
// 职责：把记忆候选的选中移动、编辑、手动新增、删除四类操作收敛为一个
// hook，内部统一走 selectedMemoriesReducer 并回写 draft 的 step3Result
// 与 step3.selectedMemoryIds。仅通过入参读写 Shell 状态；回调随渲染重建，
// 与原内联闭包行为一致。
import {
  addManualMemory,
  deleteMemory,
  moveMemory,
  updateMemory,
  type MemoryDraftState,
} from "../selectedMemoriesReducer";
import type { MemoryCandidate, WorkshopDraft } from "../types";

type MemoryCandidatePatch = Pick<MemoryCandidate, "display_title" | "content">;

type UseStep3MemoryActionsArgs = {
  draft: WorkshopDraft;
  setDraft: (next: WorkshopDraft) => void;
};

/**
 * 返回 Step3Memory 所需的四个候选操作回调；所有操作都要求当前存在
 * step3Result，否则静默忽略（与原内联实现一致）。
 */
export function useStep3MemoryActions({ draft, setDraft }: UseStep3MemoryActionsArgs) {
  function editCandidates(change: (state: MemoryDraftState) => MemoryDraftState) {
    const result = draft.step3Result;
    if (!result) return;
    const previous = { candidates: result.memoryCandidates, selectedIds: draft.step3.selectedMemoryIds };
    const next = change(previous);
    setDraft({
      ...draft,
      step3Result: { ...result, memoryCandidates: next.candidates },
      step3: next.selectedIds === previous.selectedIds ? draft.step3
        : { ...draft.step3, selectedMemoryIds: next.selectedIds },
    });
  }

  return {
    onMove: (id: string) => editCandidates(state => moveMemory(state, id)),
    onCandidateEdit: (id: string, patch: MemoryCandidatePatch) =>
      editCandidates(state => updateMemory(state, id, patch)),
    onCandidateAdd: (memory: MemoryCandidatePatch) =>
      editCandidates(state => addManualMemory(state, { ...memory, id: `manual-${crypto.randomUUID()}` })),
    onCandidateDelete: (id: string) => editCandidates(state => deleteMemory(state, id)),
  };
}
