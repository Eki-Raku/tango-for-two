import {
  DRAFT_SCHEMA_VERSION,
  STORAGE_KEY_PREFIX,
} from "./constants";
import {
  FIELD_ORDER,
  type FieldKey,
  type FieldOutcome,
  type WorkshopDraft,
} from "./types";
import { normalizeAllowIntimateRelationship } from "./relationshipTrackOptions";
import { normalizeProfileWarnings } from "./profileWarnings";
import { emptyStep2State, emptyStep3State } from "./workshopDraftReset";

export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function storageKey(accountScopeKey: string): string {
  const normalizedScopeKey = String(accountScopeKey || "").trim();
  if (!normalizedScopeKey) return "";
  return `${STORAGE_KEY_PREFIX}scope.${encodeURIComponent(normalizedScopeKey)}`;
}

export function isSchemaCompatible(value: unknown): boolean {
  return Boolean(
    value && typeof value === "object" && (value as { schemaVersion?: number }).schemaVersion === DRAFT_SCHEMA_VERSION,
  );
}

const EMPTY_FIELD_FAILURE = "该字段未生成可用内容，请重新生成或手动填写。";

function isFieldOutcome(value: unknown): value is FieldOutcome {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<FieldOutcome>;
  return (
    (candidate.state === "succeeded" || candidate.state === "failed" || candidate.state === "skipped")
    && typeof candidate.reason_code === "string"
    && typeof candidate.reason_message === "string"
    && typeof candidate.retryable === "boolean"
  );
}

/**
 * Keep persisted drafts and an older backend response usable while the server
 * rolls forward. A real backend outcome always wins; only absent/malformed
 * outcomes receive a conservative local fallback.
 */
export function normalizeFieldOutcomes(
  candidatesByField: Record<FieldKey, string[]>,
  incoming?: Partial<Record<FieldKey, FieldOutcome>>,
): Record<FieldKey, FieldOutcome> {
  const outcomes = {} as Record<FieldKey, FieldOutcome>;
  for (const field of FIELD_ORDER) {
    const supplied = incoming?.[field];
    if (isFieldOutcome(supplied)) {
      outcomes[field] = supplied;
      continue;
    }
    const hasContent = (candidatesByField[field] ?? []).some(
      (value) => String(value ?? "").trim().length > 0,
    );
    outcomes[field] = hasContent
      ? { state: "succeeded", reason_code: "", reason_message: "", retryable: false }
      : {
          state: "failed",
          reason_code: "MISSING_RESULT",
          reason_message: EMPTY_FIELD_FAILURE,
          retryable: true,
        };
  }
  return outcomes;
}

export function generateCreationToken(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replace(/-/g, "");
  }
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export function createFreshDraft(): WorkshopDraft {
  return {
    schemaVersion: DRAFT_SCHEMA_VERSION,
    stage: 1,
    immersion: true,
    name: "",
    sourceWork: "",
    referenceImages: [],
    activeTask: null,
    creationToken: generateCreationToken(),
    creationReceipt: null,
    step1Result: null,
    step2: emptyStep2State(),
    step3Result: null,
    step3: emptyStep3State(),
    updatedAt: Date.now(),
  };
}

function normalizeDraft(parsed: WorkshopDraft): WorkshopDraft {
  return {
    ...parsed,
    activeTask: normalizeActiveTask(parsed.activeTask),
    creationReceipt: parsed.creationReceipt && typeof parsed.creationReceipt === "object" && typeof parsed.creationReceipt.characterId === "number"
      ? {
          characterId: parsed.creationReceipt.characterId,
          name: String(parsed.creationReceipt.name || ""),
          ...(Object.hasOwn(parsed.creationReceipt, "avatarTaskId")
            ? { avatarTaskId: parsed.creationReceipt.avatarTaskId || null } : {}),
          ...(parsed.creationReceipt.avatarStartUnconfirmed === true ? { avatarStartUnconfirmed: true } : {}),
        }
      : null,
    step3: {
      selectedMemoryIds: parsed.step3?.selectedMemoryIds ?? [],
      seedTags: parsed.step3?.seedTags ?? [],
      generateAvatar: parsed.step3?.generateAvatar !== false,
      allowIntimateRelationship: normalizeAllowIntimateRelationship(
        parsed.step3?.allowIntimateRelationship,
      ),
      selectedStickerUrls: parsed.step3?.selectedStickerUrls ?? [],
    },
    step1Result: parsed.step1Result
      ? {
          warnings: normalizeProfileWarnings(parsed.step1Result.warnings),
          candidatesByField: parsed.step1Result.candidatesByField,
          summariesByField: parsed.step1Result.summariesByField,
          baseValues: parsed.step1Result.baseValues,
          eventDeltas: parsed.step1Result.eventDeltas,
          queryHash: parsed.step1Result.queryHash,
          sourceProfileTaskId: parsed.step1Result.sourceProfileTaskId,
          roleNameEn: parsed.step1Result.roleNameEn ?? "",
          stickerReferences: parsed.step1Result.stickerReferences ?? [],
          fieldOutcomes: normalizeFieldOutcomes(
            parsed.step1Result.candidatesByField,
            parsed.step1Result.fieldOutcomes,
          ),
        }
      : null,
  };
}

function normalizeActiveTask(value: WorkshopDraft["activeTask"] | undefined): WorkshopDraft["activeTask"] {
  if (!value || typeof value !== "object") return null;
  if (typeof value.taskId !== "string" || !value.taskId.trim()) return null;
  if (value.taskKind !== "profile" && value.taskKind !== "memory") return null;
  if (!value.intent || typeof value.intent !== "object") return null;
  if (!(["profile", "memory", "memory-append", "field"] as const).includes(value.intent.kind)) return null;
  return value;
}

export function saveDraft(storage: DraftStorage, draft: WorkshopDraft, accountScopeKey: string): boolean {
  const key = storageKey(accountScopeKey);
  if (!key) return false;
  const snapshot = { ...draft, updatedAt: Date.now() };
  try {
    storage.setItem(key, JSON.stringify(snapshot));
    return true;
  } catch (err) {
    if (typeof console !== "undefined") {
      console.warn("[workshop] saveDraft failed (quota?)", err);
    }
    return false;
  }
}

export function loadDraft(storage: DraftStorage, accountScopeKey: string): WorkshopDraft | null {
  const key = storageKey(accountScopeKey);
  if (!key) return null;
  const raw = storage.getItem(key);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!isSchemaCompatible(parsed) || typeof parsed.creationToken !== "string" || !parsed.creationToken.trim()) return null;
    return normalizeDraft(parsed as WorkshopDraft);
  } catch {
    return null;
  }
}

export function shouldPromptForDraftRestore(draft: WorkshopDraft | null): boolean {
  return Boolean(draft && draft.stage > 1);
}

export function clearDraft(storage: DraftStorage, accountScopeKey: string): void {
  const key = storageKey(accountScopeKey);
  if (key) storage.removeItem(key);
}
