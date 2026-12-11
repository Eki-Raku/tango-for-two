import {
  request,
  type SessionBoundRequestOptions,
  type ThemeAccent,
} from "./core";
import type {
  RelationshipEvidenceProbe,
  RelationshipHealth,
  RelationshipPolicy,
  RelationshipStageDiagnostics,
  RelationshipSummary,
} from "./role";

export type SensitiveSettingsPayload = {
  provider_mapping?: Record<string, {
    api_key?: string;
    proxy_url?: string;
    sensitive_operations?: Partial<Record<"api_key" | "proxy_url", "unchanged" | "set" | "clear">>;
  }>;
};

export type UserModelCapabilityGroup =
  | "chat"
  | "web_search"
  | "vision"
  | "embedding"
  | "rerank"
  | "image"
  | "speech_recognition"
  | "speech_synthesis";

export type UserModelOverride = {
  capability_group: UserModelCapabilityGroup;
  base_url: string;
  api_key: "" | "__DETECTED__";
  api_key_configured: boolean;
  model_name: string;
  enabled: boolean;
  last_test_status: "passed" | "failed" | null;
  last_tested_at: string | null;
};

export type NarrativeLifecycleDebug = {
  counts: {
    candidate: number;
    planned: number;
    actualized: number;
    remembered: number;
  };
  recent: Array<{
    event_pool_id: number;
    operational_status: string;
    derived_stage: "candidate" | "planned" | "actualized" | "remembered";
    proactive_event_id: number | null;
    history_id: number | null;
    memory_ids: number[];
  }>;
  integrity: {
    pseudo_consumed_count: number;
    orphan_memory_lineage_count: number;
    invisible_or_cross_timeline_source_count: number;
  };
};

export type ProactiveGovernanceDebug = {
  skip_audit: {
    total_occurrences: number;
    by_reason: Record<string, number>;
    recent: Array<{
      local_date: string;
      decision_stage: string;
      reason_code: string;
      occurrence_count: number;
      first_observed_at: number | null;
      last_observed_at: number | null;
    }>;
  };
  budget_audit: {
    estimated_calls: number;
    estimated_tokens: number;
    estimated_cost_microusd: number;
    provider_calls: number;
    by_status: Record<string, number>;
    recent: Array<{
      local_date: string;
      status: string;
      provider_called: boolean;
      estimated_calls: number;
      estimated_tokens: number;
      estimated_cost_microusd: number;
      completed_at: number | null;
      reason_code: string | null;
    }>;
  };
  feedback_audit: {
    total: number;
    by_action: Record<string, number>;
    by_status: Record<string, number>;
    recent: Array<{
      action: string;
      status: string;
      applied_at: number | null;
      expires_at: number | null;
    }>;
  };
};

export type EventChainDebugSummary = {
  role_id: number;
  account_id: string;
  timezone_name: string;
  readiness?: Record<string, unknown>;
  blockers?: string[];
  presence: Record<string, unknown>;
  active_schedule: Record<string, unknown> | null;
  last_proactive: Record<string, unknown> | null;
  event_plan_summary: {
    today: Record<string, unknown>;
    tomorrow: Record<string, unknown>;
  };
  event_plan_health?: Record<string, unknown>;
  scheduler_health?: Record<string, unknown>;
  narrative_lifecycle?: NarrativeLifecycleDebug;
  proactive_governance?: ProactiveGovernanceDebug;
  relationship_policy?: RelationshipPolicy;
  relationship_summary: RelationshipSummary;
  relationship_evidence_probe: RelationshipEvidenceProbe;
  model_usage_calibration?: ModelUsageCalibrationDebug;
  relationship_stage_diagnostics?: RelationshipStageDiagnostics;
  relationship_health?: RelationshipHealth;
  event_plan_stats: {
    total: number;
    by_status: Record<string, number>;
    by_visibility: Record<string, number>;
    recent: Array<Record<string, unknown>>;
  };
  event_pick_diagnostics: EventPickDiagnostics | null;
  humanized_job: Record<string, unknown> | null;
  memory_state: Record<string, unknown>;
  latest_diary_state: Record<string, unknown>;
};

export type ModelUsageCalibrationDebug = {
  count: number;
  items: Array<{
    estimated_input_tokens?: number;
    estimated_output_tokens?: number;
    actual_input_tokens?: number;
    actual_output_tokens?: number;
    input_delta_tokens?: number;
    output_delta_tokens?: number;
    estimated_input_cost?: number;
    estimated_output_cost?: number;
    estimated_total_cost?: number;
    provider_key?: string;
    model?: string;
    encoding_family?: string;
    profile_revision?: string;
    call_type?: string;
    currency?: string;
  }>;
};

export type EventPickDiagnostics = {
  pick_reason?: string;
  rank_score?: number;
  matched_activity?: string | null;
  window_match?: string;
  base_priority?: number;
  relationship_adjustment?: number;
  preferred_event_type_match?: boolean;
  final_rank?: number;
};

export type UserConfig = {
  user_name?: string;
  companion_name?: string;
  role_id?: number | string;
  role_name?: string;
  theme?: "light" | "dark" | "system";
  theme_accent?: ThemeAccent;
  avatar_url?: string | null;
  chat_background_url?: string | null;
};

export type OnboardingStage = "chat" | "web_search" | "vision" | "memory" | "image";

export type ReadinessResult = {
  stage: OnboardingStage;
  ready: boolean;
  missing: string[];
};

export type OnboardingReadinessReport = {
  stage: "all";
  ready: boolean;
  core_ready: boolean;
  available_count: number;
  total_count: number;
  items: Array<ReadinessResult & { required: boolean }>;
};

export type SystemIntegrityRuntimeStatus = {
  status: string;
  service?: string;
  component?: string;
  leader?: boolean;
  instance_count?: number;
  heartbeat_age_seconds?: number | null;
  last_seen_at_ms?: number | null;
  detail?: unknown;
  error_code?: string;
  error_class?: string;
};

export type SystemIntegrityLockStatus = {
  status: string;
  held: boolean;
  error_code?: string;
};

export type SystemIntegrityReport = {
  account_id: string;
  generated_at: number;
  status: "ok" | "attention" | string;
  runtime: {
    scheduler: SystemIntegrityRuntimeStatus;
    worker: SystemIntegrityRuntimeStatus;
    redis: SystemIntegrityRuntimeStatus;
  };
  queue: {
    pending_jobs: number;
    failed_jobs: number;
    stuck_jobs: number;
    expired_leases: number;
  };
  tasks: Record<string, number>;
  data: {
    orphan_memory: number;
    orphan_event: number;
    timeline_mismatch: number;
  };
  ai: {
    window_hours: number;
    provider_error_rate: number | null;
    calls: number;
    failed_calls: number;
    latency_ms: { average: number | null };
    token_usage?: {
      prompt_tokens: number;
      completion_tokens: number;
    };
  };
  deployment: {
    migration: {
      at_head: boolean;
      current_revision: string;
      head_revision: string;
    };
    runtime_locks: {
      scheduler: SystemIntegrityLockStatus;
    };
  };
  findings: Array<{
    code?: string;
    count?: number;
    action?: string;
  }>;
  notes: string[];
};

export const systemApi = {
  getOnboardingReadiness(stage: OnboardingStage, backendPath?: string) {
    return request<ReadinessResult>(`/system/onboarding/readiness?stage=${stage}`, {
      method: "GET",
      backendPath,
    });
  },
  getOnboardingReadinessReport(
    backendPath?: string,
    requestScope?: SessionBoundRequestOptions,
  ) {
    return request<OnboardingReadinessReport>("/system/onboarding/readiness?stage=all", {
      method: "GET",
      backendPath,
      ...requestScope,
    });
  },
  fetchLocalConfig(backendPath?: string, signal?: AbortSignal) {
    return request<UserConfig>("/system/config", {
      method: "POST",
      backendPath,
      body: {},
      signal,
    });
  },
  saveLocalConfig(payload: Record<string, unknown>, backendPath?: string) {
    return request<null>("/system/config", {
      method: "PUT",
      backendPath,
      body: payload,
    });
  },
};
