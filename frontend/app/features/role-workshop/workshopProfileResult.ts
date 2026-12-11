import { initialFieldState } from "./cursorReducer";
import { normalizeFieldOutcomes } from "./draftStore";
import { computeQueryHash } from "./hashUtils";
import { normalizeProfileWarnings } from "./profileWarnings";
import type { ProfileCandidatesData, Step1Result, WorkshopDraft, WorkshopRoleInput, WorkshopWarning } from "./types";

export function projectWorkshopProfile(
  data: ProfileCandidatesData,
  input: WorkshopRoleInput,
  receipt: {
    summaries: NonNullable<ProfileCandidatesData["summaries_by_field"]>;
    warnings?: WorkshopWarning[];
    sourceTaskId?: string;
  },
): { step1Result: Step1Result; step2: WorkshopDraft["step2"] } {
  const candidates = data.candidates_by_field;
  return {
    step1Result: {
      warnings: normalizeProfileWarnings(receipt.warnings),
      sourceProfileTaskId: receipt.sourceTaskId,
      candidatesByField: candidates,
      summariesByField: receipt.summaries,
      fieldOutcomes: normalizeFieldOutcomes(candidates, data.field_outcomes),
      roleNameEn: data.role_name_en ?? "",
      baseValues: data.base_values,
      eventDeltas: data.event_deltas,
      queryHash: computeQueryHash(input),
    },
    step2: initialFieldState(candidates, receipt.summaries),
  };
}
