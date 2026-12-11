import type { MemoryCandidatesData, WorkshopDraft, WorkshopTaskIntent } from "./types";
import { computeProfileHash } from "./hashUtils";
import { profileFromDraft } from "./workshopCreatePayload";

/** 只把同一草稿及资料版本的单条结果追加到最新编辑；重复回执不重复追加。 */
export function appendMemoryResult(draft: WorkshopDraft, intent: WorkshopTaskIntent, data: MemoryCandidatesData): WorkshopDraft {
  if (intent.kind !== "memory-append" || draft.stage !== 3 || !draft.step3Result
    || draft.creationToken !== intent.creationToken
    || computeProfileHash(profileFromDraft(draft)) !== intent.profileHash
    || draft.step3Result.profileHash !== intent.profileHash || !Array.isArray(data?.memory_candidates) || data.memory_candidates.length !== 1) return draft;
  const candidate = data.memory_candidates[0];
  if (!candidate || typeof candidate.id !== "string" || !candidate.id.trim()
    || typeof candidate.content !== "string" || !candidate.content.trim() || typeof candidate.display_title !== "string") return draft;
  if (draft.step3Result.memoryCandidates.some(item => item.id === candidate.id || item.content.trim() === candidate.content.trim())) return draft;
  return { ...draft, step3Result: { ...draft.step3Result,
    memoryCandidates: [...draft.step3Result.memoryCandidates, candidate], lastGeneratedMemoryId: candidate.id } };
}
