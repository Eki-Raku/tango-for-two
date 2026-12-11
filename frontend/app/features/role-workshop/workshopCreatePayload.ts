import {
  FIELD_ORDER,
  type FieldKey,
  type MemoryCandidate,
  type WorkshopCreatePayload,
  type WorkshopDraft,
  type VisualReference,
} from "./types";
import { DEFAULT_RELATIONSHIP_TRACK } from "./relationshipTrackOptions";

export function profileFromDraft(draft: WorkshopDraft): Record<FieldKey, string> {
  const out = {} as Record<FieldKey, string>;
  for (const k of FIELD_ORDER) out[k] = draft.step2.selections[k].value;
  return out;
}

export function summariesFromDraft(draft: WorkshopDraft): Record<FieldKey, string> {
  const out = {} as Record<FieldKey, string>;
  for (const k of FIELD_ORDER) out[k] = draft.step2.selections[k].summary;
  return out;
}

export function buildWorkshopCreatePayload(draft: WorkshopDraft, stickerReferences: VisualReference[] = []): WorkshopCreatePayload | null {
  if (!draft.step1Result || !draft.step3Result) return null;
  const selectedMemories: MemoryCandidate[] = draft.step3Result.memoryCandidates.filter((candidate) =>
    draft.step3.selectedMemoryIds.includes(candidate.id),
  );
  const selectedStickerUrls = new Set(draft.step3.selectedStickerUrls);
  const userStickerIds = stickerReferences.flatMap(reference =>
    reference.accountStickerId && selectedStickerUrls.has(reference.url) ? [reference.accountStickerId] : [],
  );

  return {
    name: draft.name,
    generate_avatar: draft.step3.generateAvatar !== false,
    role_name_en: draft.step1Result.roleNameEn,
    source_work: draft.sourceWork,
    immersion: draft.immersion,
    profile: profileFromDraft(draft),
    summaries: summariesFromDraft(draft),
    base_values: draft.step1Result.baseValues,
    event_deltas: draft.step1Result.eventDeltas,
    appearance_references: draft.referenceImages,
    user_sticker_ids: userStickerIds,
    allow_intimate_relationship: draft.step3.allowIntimateRelationship === true,
    relationship_track: DEFAULT_RELATIONSHIP_TRACK,
    selected_memories: selectedMemories,
    seed_tags: draft.step3.seedTags,
    creation_token: draft.creationToken,
  };
}
