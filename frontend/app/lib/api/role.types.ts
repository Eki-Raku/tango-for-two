// Role 域 API 的类型契约：列表/详情、关系投影与认知、预设角色、视觉参考与
// 生成任务。自 role.ts 连续拆出；role.ts 以显式清单再导出保持 barrel 面不变。
export type RoleListItem = {
  role_id: number;
  role_name: string;
  role_name_en?: string;
  portrait_url?: string | null;
  avatar_url?: string | null;
  updated_at?: string;
  event_delta_count?: number;
  background_summary?: string;
  /** 账号共享角色标识与自主生活启用状态。 */
  shared?: boolean;
  background_enabled?: boolean;
  /** 旧归档时间，保留用于识别历史记录。 */
  archived_at?: string | null;
};

export type PresetRolePalette = {
  primary: string;
  accent: string;
  glow: string;
  orb: string;
};

export type PresetRoleChoice = {
  role_id: number;
  role_name: string;
  slug?: string;
  age?: number;
  occupation?: string;
  title?: string;
  tagline?: string;
  summary?: string;
  opening_line?: string;
  personality_tags?: string[];
  avatar_label?: string;
  avatar_url?: string | null;
  palette?: PresetRolePalette;
  companion_name?: string;
  role_background?: string;
  role_appearance?: string;
  speech_pattern?: string;
  world_setting?: string;
  extra_rules?: string;
};

export type BasePoint = {
  valence: number;
  arousal: number;
  control: number;
  trust: number;
  distance: number;
  boundary: number;
};

export type EventDelta = BasePoint & {
  delta_type: string;
};

export type RoleFieldSummaries = {
  background: string;
  appearance?: string;
  speech_pattern: string;
  world_setting: string;
  extra_rules: string;
};

export type VisualReferenceEvidence = {
  url: string;
  origin: "auto_discovered" | "user_confirmed";
  status: "accepted" | "needs_user_selection";
  source_provider?: string;
  source_url?: string;
  source_title?: string;
  confidence?: number;
  evidence_version: number;
};

export type RoleMediaOptions = { mediaRevision?: number; originalAssetId?: string | null; operationId?: string; originalFile?: File };
export type RoleMediaResponse = Pick<RoleDetail, "role_id" | "portrait_url" | "avatar_url" | "media_revision" | "original_url" | "original_asset_id"> & {
  source_asset_id?: string | null;
};

export type RoleDetail = {
  archived_at?: string | null;
  shared?: boolean;
  background_enabled?: boolean;
  interaction_mode?: "remote" | "scene";
  media_revision?: number;
  profile_revision?: number;
  original_url?: string | null;
  original_asset_id?: string | null;
  role_id: number;
  role_name: string;
  role_name_en?: string;
  companion_name: string;
  role_timezone: string | null;
  portrait_url?: string | null;
  avatar_url?: string | null;
  source_work?: string;
  visual_reference_urls?: string[];
  visual_reference_evidence?: VisualReferenceEvidence[];
  role_background: string;
  role_appearance: string;
  speech_pattern: string;
  world_setting: string;
  extra_rules: string;
  summaries?: RoleFieldSummaries;
  tags?: string[];
  debug_revision?: string;
  base_point: BasePoint;
  event_deltas: EventDelta[];
};

export type RoleVisualReferencesResponse = {
  role_id: number;
  visual_reference_urls: string[];
  visual_reference_evidence: VisualReferenceEvidence[];
};

export type RoleSticker = {
  id: number;
  asset_url: string;
  label: string;
  source_type: string;
  source_url: string;
  mime_type: "image/png" | "image/jpeg" | "image/webp" | "image/gif" | string;
  size_bytes: number;
  display_order: number;
  created_at: string | null;
};

export type RelationshipTrack =
  | "companion"
  | "friendship"
  | "romantic"
  | "familial_child"
  | "familial_parent"
  | "familial_sibling"
  | "mentor"
  | "custom";

export type RelationshipStage =
  | "stranger"
  | "acquaintance"
  | "familiar"
  | "trusted"
  | "close"
  | "bonded";

export type RelationshipTrackContext = {
  type: RelationshipTrack | string;
  source: "bond" | "fallback" | string;
  locked: boolean;
  warnings: string[];
};

export type RelationshipSummarySource =
  | "adaptive_persona"
  | "stage_fallback"
  | "conservative_fallback";

export type RelationshipSummary = {
  text: string;
  source: RelationshipSummarySource | string;
  is_fallback: boolean;
  warnings: string[];
};

export type RelationshipAggregate = {
  valence: number;
  arousal: number;
  control: number;
  trust: number;
  distance: number;
  boundary: number;
  stage: RelationshipStage | string;
  relationship_track: RelationshipTrack | string;
  allow_intimate_relationship: boolean;
  total_messages: number;
  first_met_at: number | null;
  last_active_at: number | null;
  last_updated_at: number | null;
};

export type RelationshipEvidenceProbe = {
  recent_count: number;
  direction_counts: Record<string, number>;
  event_type_counts: Record<string, number>;
  latest_occurred_at: number | string | null;
  recent: Array<Record<string, unknown>>;
};

export type RelationshipPolicy = {
  stage: RelationshipStage | string;
  relationship_track: RelationshipTrackContext;
  allow_intimate_relationship?: boolean;
  source: "bond" | "fallback" | string;
  expression_boundary: Record<string, unknown>;
  memory_depth: Record<string, unknown>;
  proactive_boundary: Record<string, unknown>;
  event_plan_event_types: string[];
  warnings: string[];
  role_name_source?: string;
};

export type RelationshipStageContract = {
  policy_version: number;
  stage_name: string;
  advance_requires: string[];
  regress_when: string[];
  allowed_expressions: string[];
  prohibited_expressions: string[];
  user_authorization_capabilities: Record<string, {
    enabled: boolean;
    requires_explicit_user_authorization: boolean;
  }>;
};

export type RelationshipStageExplanation = {
  title: string;
  detail: string;
  state: "building" | "waiting" | "paused" | "steady" | string;
};

export type RelationshipHealth = {
  status: "ok" | "fallback" | "needs_review" | string;
  blockers: string[];
  warnings: string[];
};

export type RelationshipStageDiagnostics = {
  current_stage: RelationshipStage | string;
  last_stage_transition_at: number | string | null;
  last_stage_transition_reason: string | null;
  next_candidate_stage: RelationshipStage | string | null;
  transition_blockers: string[];
  warnings: string[];
  evidence_status?: "ok" | "partial" | "fallback" | string;
  evidence_counts?: Record<string, number>;
  unresolved_negative_signal?: boolean;
  unresolved_boundary_signal?: boolean;
  active_days_30d?: number;
  multidimensional_evidence?: Record<string, number>;
  evidence_blockers?: string[];
  evidence_warnings?: string[];
};

export type RelationshipPolicyResponse = {
  role_id: number;
  allow_intimate_relationship?: boolean;
  intimacy_setting_locked?: boolean;
  lineage_id?: string | null;
  boundary_version?: number;
  relationship_policy: RelationshipPolicy;
  relationship_stage_contract?: RelationshipStageContract;
  relationship_summary: RelationshipSummary;
  relationship_cognition?: RelationshipCognitionProjection;
  relationship_stage_explanation?: RelationshipStageExplanation;
  relationship_stage_diagnostics?: RelationshipStageDiagnostics;
  relationship_health: RelationshipHealth;
};

export type RelationshipCognitionItem = {
  id: string;
  key: string;
  summary: string;
};

export type RelationshipCognitionProjection = {
  user_model: RelationshipCognitionItem[];
  shared_history: RelationshipCognitionItem[];
  relationship_model: RelationshipCognitionItem[];
  role_adaptations: RelationshipCognitionItem[];
};

export type RelationshipCognitionSection = keyof RelationshipCognitionProjection;

export type RelationshipCognitionAuditItem = {
  action_id: string;
  action_type: "correct" | "forget" | "confirm_hypothesis" | "undo" | string;
  section: RelationshipCognitionSection | null;
  key: string | null;
  summary: string;
  observed_at: number;
  can_undo: boolean;
  reverts_action_id: string | null;
};

export type RelationshipBeliefHistoryItem = {
  revision_id: string;
  belief_id: string;
  stable_key: string;
  perspective: string;
  summary: string;
  authority: "model_derived" | "user_confirmed" | "user_corrected" | string;
  status: "active" | "superseded" | "invalidated" | "resolved" | string;
  operation: string;
  revision_no: number;
  valid_from: number;
  valid_to: number | null;
  source_categories: Array<"memory" | "relationship_event" | "user_action" | string>;
};

export type RelationshipCognitionManagement = {
  role_id: number;
  revision: number;
  sections: RelationshipCognitionProjection;
  private_hypotheses: RelationshipCognitionItem[];
  audit: RelationshipCognitionAuditItem[];
  belief_history?: RelationshipBeliefHistoryItem[];
};

export type RelationshipBeliefHistory = {
  role_id: number;
  items: RelationshipBeliefHistoryItem[];
};

export type AvatarGenerationTask = {
  task_id: string;
  kind: "avatar";
  role_id: number;
  state: "pending" | "running" | "succeeded" | "failed" | "cancelled";
  phase: "queued" | "generating" | "saving" | "preparing" | "cropping" | "applying" | "verifying" | "not_applied" | "done" | "cancel_sync" | "cancel_sent" | "cancel_unsent";
  completion_mode?: "auto_applied";
  application_status?: "pending" | "applied" | "not_applied";
  original_url?: string | null;
  original_asset_id?: string | null;
  automatic_generation_paused?: boolean;
  error_code?: string | null;
  error_message?: string | null;
  avatar_url?: string | null;
  attempt_count: number;
  last_attempt_at?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
};

