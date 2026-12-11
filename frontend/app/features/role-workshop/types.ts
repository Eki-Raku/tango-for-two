export type FieldKey =
  | "background"
  | "speech_pattern"
  | "world_setting"
  | "extra_rules";

export const FIELD_ORDER: readonly FieldKey[] = [
  "background",
  "speech_pattern",
  "world_setting",
  "extra_rules",
] as const;

export type BaseValues = {
  valence: number;
  arousal: number;
  control: number;
  trust: number;
  distance: number;
  boundary: number;
};

export type EventDelta = {
  delta_type: string;
  valence: number;
  arousal: number;
  control: number;
  trust: number;
  distance: number;
  boundary: number;
};

export type MemoryCandidate = {
  id: string;
  display_title: string;
  content: string;
  kind: "memory" | "trait" | "world";
  tags: string[];
  confidence: number;
};

export type VisualReference = {
  url: string;
  accountStickerId?: number;
  mime_type?: string;
  page_url?: string;
  title?: string;
  source?: string;
};

export type RelationshipTrack = "companion";

/**
 * Per-field terminal state from the workshop runner. A profile task may
 * complete while one field is intentionally blank, so Step 2 needs this
 * outcome to distinguish "nothing was found" from a successful value.
 */
export type FieldOutcome = {
  state: "succeeded" | "failed" | "skipped";
  reason_code: string;
  reason_message: string;
  retryable: boolean;
};

export type Step1Result = {
  warnings?: WorkshopWarning[];
  sourceProfileTaskId?: string;
  candidatesByField: Record<FieldKey, string[]>;
  summariesByField: Record<FieldKey, string[]>;
  fieldOutcomes: Record<FieldKey, FieldOutcome>;
  roleNameEn: string;
  baseValues: BaseValues;
  eventDeltas: EventDelta[];
  /** 仅恢复旧草稿中用户已经选取的本地贴纸；新任务不再发现候选。 */
  stickerReferences?: VisualReference[];
  queryHash: string; // hash(name + sourceWork + immersion)
};

export type Step3Result = {
  warnings?: string[];
  lastGeneratedMemoryId?: string;
  memoryCandidates: MemoryCandidate[];
  seedTagsInitial: string[];
  profileHash: string; // hash(4 field values)
};

export type FieldSelection = {
  value: string;   // full LLM-facing content (steers roleplay)
  summary: string; // short blurb shown in the read-only card box
};

export type WorkshopCreationReceipt = {
  characterId: number;
  name: string;
  avatarTaskId?: string | null;
  avatarStartUnconfirmed?: boolean;
};

export type WorkshopDraft = {
  schemaVersion: 3;
  stage: 1 | 2 | 3;
  immersion: boolean;
  name: string;
  sourceWork: string;
  referenceImages: VisualReference[];
  activeTask: WorkshopActiveTask | null;
  creationToken?: string;
  creationReceipt?: WorkshopCreationReceipt | null;
  step1Result: Step1Result | null;
  step2: {
    cursors: Record<FieldKey, number>;
    selections: Record<FieldKey, FieldSelection>;
  };
  step3Result: Step3Result | null;
  step3: {
    selectedMemoryIds: string[];
    seedTags: string[];
    generateAvatar: boolean;
    allowIntimateRelationship: boolean;
    selectedStickerUrls: string[];
  };
  updatedAt: number;
};

export type WorkshopRoleInput = Pick<WorkshopDraft, "name" | "sourceWork" | "immersion">;

export type StartProfileInput = WorkshopRoleInput & {
  skipSearch?: boolean;
  regenerateField?: FieldKey;
  sourceProfileTaskId?: string;
  regenerationContext?: import("./fieldRegenerationSnapshot").FieldRegenerationContext;
};

export type StartMemoryInput = WorkshopRoleInput & {
  single?: boolean;
  existingMemories?: Pick<MemoryCandidate, "content">[];
  profile: Record<FieldKey, string>;
};

export type WorkshopTaskIntent =
  | { kind: "profile"; input: WorkshopRoleInput & { skipSearch?: boolean } }
  | { kind: "memory"; profile: Record<FieldKey, string>; profileHash: string }
  | { kind: "memory-append"; profileHash: string; creationToken: string }
  | { kind: "field"; field: FieldKey; snapshot?: import("./fieldRegenerationSnapshot").FieldRegenerationSnapshot };

export type WorkshopActiveTask = {
  taskId: string;
  taskKind: "profile" | "memory";
  intent: WorkshopTaskIntent;
};

export type WorkshopWarning = { code: string; message: string; shard?: string };

export type WorkshopOk<T> = {
  status: "ok";
  data: T;
  warnings?: WorkshopWarning[];
};

export type WorkshopErrEnvelope = {
  status: "error";
  error_code: string;
  error_message: string;
  details?: unknown;
};

export type WorkshopEnvelope<T> = WorkshopOk<T> | WorkshopErrEnvelope;

export type ProfileCandidatesData = {
  warnings?: WorkshopWarning[];
  candidates_by_field: Record<FieldKey, string[]>;
  summaries_by_field?: Record<FieldKey, string[]>;
  field_outcomes?: Partial<Record<FieldKey, FieldOutcome>>;
  role_name_en?: string;
  base_values: BaseValues;
  event_deltas: EventDelta[];
  sticker_references?: VisualReference[];
};

export type FieldRegenerationData = {
  regeneration_revision?: string;
  background_context_sha256?: string;
  field: FieldKey;
  value: string;
  summary: string;
  placeholder: boolean;
  field_outcome?: FieldOutcome;
};

export type MemoryCandidatesData = {
  warnings?: string[];
  memory_candidates: MemoryCandidate[];
  seed_tags: string[];
};

export type WorkshopCreatePayload = {
  name: string;
  role_name_en?: string;
  source_work: string;
  immersion: boolean;
  profile: Record<FieldKey, string>;
  summaries?: Record<FieldKey, string>;
  base_values: BaseValues;
  event_deltas: EventDelta[];
  appearance_references?: VisualReference[];
  sticker_references?: VisualReference[];
  user_sticker_ids?: number[];
  allow_intimate_relationship: boolean;
  relationship_track: RelationshipTrack;
  selected_memories: MemoryCandidate[];
  seed_tags: string[];
  creation_token?: string;
  generate_avatar?: boolean;
};

export type WorkshopCreateData = { character_id: number; name: string; avatar_task?: { task_id: string } | null; avatar_start_unconfirmed?: boolean };

// ---------- Task model envelope (added 2026-05-19, plan §4) ----------
//
// Persisted workshop task wire shape returned by the native backend.
// Polling code (useWorkshopTask, lands Commit 13) consumes these. The
// reducer (Commit 12) only sees TaskState + the derived view-model.

export type TaskKind = "profile" | "memory" | "avatar";

export type TaskState =
  | "pending"
  | "running"
  | "cancelling"
  | "cancelled"
  | "succeeded"
  | "failed";

export type TaskPhase = "search" | "fan_out" | "post" | null;

export type ShardState =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "skipped";


export type ShardEnvelope = {
  key: string;            // "background" / "appearance" / ... / "personality" / "memory"
  state: ShardState;
  error_code?: string | null;
  started_at_ms?: number | null;
  finished_at_ms?: number | null;
  /** Optional observable sub-stage emitted by a long-running backend shard. */
  substage?: string | null;
  /** Wall-clock elapsed for the current shard, mirrored from the backend
   * envelope so the overlay can show a per-shard timer. */
  elapsed_ms?: number | null;
};

export type TaskProgress = { completed: number; total: number };

export type TaskErrorEnvelope = {
  status: "error";
  error_code: string;
  error_message: string;
};

export type TaskEnvelope = {
  task_id: string;
  kind: TaskKind;
  state: TaskState;
  phase: TaskPhase;
  started_at_ms: number | null;
  finished_at_ms: number | null;
  elapsed_ms: number;
  shards: ShardEnvelope[];
  progress: TaskProgress;
  // result is the success payload — ProfileCandidatesData or
  // MemoryCandidatesData wrapped in {status:"ok", data:{...}}.
  result: { status: "ok"; data: unknown } | null;
  error: TaskErrorEnvelope | null;
  warnings: WorkshopWarning[];
};
