import { request } from "./core";

export type MemoryRecord = {
  id: number;
  role_id?: number;
  lineage_id?: string;
  current_revision_id?: string;
  memory_type: "short_term" | "long_term" | "diary";
  memory_key?: string;
  title?: string;
  summary?: string;
  content: string;
  topics?: string[];
  tags?: string[];
  importance?: number;
  confidence?: number;
  emotional_intensity?: number;
  recurrence_count?: number;
  source_history_ids?: number[];
  source_memory_ids?: number[];
  metadata?: Record<string, unknown>;
  is_archived?: boolean;
  expires_at?: number | null;
  presentation?: MemoryPresentation;
  created_at?: string;
  updated_at?: string;
};

export type MemoryHistoryReason = "current" | "ttl_expired" | "user_forgotten"
  | "forgotten_source" | "source_corrected" | "user_marked_incorrect"
  | "continuity_hidden" | "validity_inactive" | "archived" | "source_ineligible"
  | "invalid_time" | "not_yet_effective";

export type MemoryPresentation = {
  view: "current" | "history";
  reason: MemoryHistoryReason;
  correction_authority_active: boolean;
};

export type MemoryViewCounts = {
  current_count: number;
  history_count: number;
  has_more: boolean;
  as_of: number;
};

export type MemoryHistoryPage = MemoryViewCounts & {
  items: MemoryRecord[];
  view: "history";
  offset: number;
  limit: number;
};

export type MemoryProvenanceAudit = {
  label: string;
  created_at?: string;
};

export type MemoryProvenanceSource = {
  kind: "conversation" | "memory";
  label: string;
};

export type MemoryProvenance = {
  source_summary: {
    conversation_sources: MemoryProvenanceSource[];
    memory_sources: MemoryProvenanceSource[];
  };
  audits: MemoryProvenanceAudit[];
};

export type MemoryProvenanceMessage = {
  id: number;
  speaker: string;
  role: "user" | "assistant";
  timestamp: number | null;
  excerpt: string;
  content: string;
};

export type MemoryProvenanceMessagePage = {
  items: MemoryProvenanceMessage[];
  snapshot: string;
  has_more: boolean;
  next_after_id: number | null;
  empty_reason: "no_declared_sources" | "unavailable_sources" | null;
};

export type MemorySourceUnavailableReason = "missing_source" | "source_changed" | "source_ineligible" | "source_expired" | "permission_denied";
export type MemorySourceMaterial = {
  source_index: number;
  status: "available";
  reason: null;
  id: number;
  revision_id: string;
  memory_type: "short_term" | "long_term" | "diary";
  title: string;
  excerpt: string;
  content: string;
  occurred_at: number | null;
} | { source_index: number; status: "unavailable"; reason: MemorySourceUnavailableReason };
export type MemorySourceMaterialPage = {
  items: MemorySourceMaterial[];
  snapshot: string;
  has_more: boolean;
  next_after_index: number | null;
  empty_reason: "no_declared_sources" | "unverifiable_source_snapshot" | null;
};

export type MemoryAction = "mark_important" | "mark_incorrect" | "prohibit_proactive" | "hide_from_continuity";

export type DiaryReader = {
  shared?: boolean;
  role_id: number;
  role_archived?: boolean;
  lineage_id: string | null;
  month: string;
  selected_date: string;
  entry_dates: string[];
  selected_entry: MemoryRecord | null;
  latest_date: string | null;
  diary_context: NonNullable<MemoryDashboard["diary_context"]>;
};

export type MemoryDashboard = {
  shared?: boolean;
  role_archived?: boolean;
  short_term: MemoryRecord[];
  long_term: MemoryRecord[];
  diary: MemoryRecord[];
  memory_view?: MemoryViewCounts;
  diary_context?: {
    local_date: string;
    timezone_name: string;
    invalidated_dates: { date: string; reason: "source_corrected" }[];
  };
  persona: {
    relationship_summary?: string;
    adaptive_prompt?: string;
    topic_imprints?: string[];
    drift_score?: number;
    last_diary_excerpt?: string;
  };
  relationship_state: Record<string, number>;
  stats: {
    short_term_count: number;
    long_term_count: number;
    diary_count: number;
  };
};

export const memoryApi = {
  fetchDiaryReader(roleId: number, options: { month?: string; date?: string; signal?: AbortSignal } = {}, backendPath?: string) {
    const query = new URLSearchParams({ role_id: String(roleId) });
    if (options.month) query.set("month", options.month);
    if (options.date) query.set("date", options.date);
    return request<DiaryReader>(`/memory/diaries?${query}`, { method: "GET", backendPath, signal: options.signal });
  },
  getProvenanceMemories(id: number, roleId: number, options: { lineageId: string; revisionId: string; afterIndex?: number; limit?: number; snapshot?: string; signal?: AbortSignal }, backendPath?: string) {
    const query = new URLSearchParams({ role_id: String(roleId), lineage_id: options.lineageId,
      revision_id: options.revisionId, after_index: String(options.afterIndex ?? 0) });
    if (options.limit !== undefined) query.set("limit", String(options.limit));
    if (options.snapshot) query.set("snapshot", options.snapshot);
    return request<MemorySourceMaterialPage>(`/memory/entry/${id}/provenance/memories?${query}`, { method: "GET", backendPath, signal: options.signal });
  },
  getProvenanceMessages(id: number, roleId: number, options: { lineageId: string; revisionId: string; afterId?: number; snapshot?: string; signal?: AbortSignal }, backendPath?: string) {
    const query = new URLSearchParams({ role_id: String(roleId), lineage_id: options.lineageId, revision_id: options.revisionId });
    if (options.afterId) query.set("after_id", String(options.afterId));
    if (options.snapshot) query.set("snapshot", options.snapshot);
    return request<MemoryProvenanceMessagePage>(`/memory/entry/${id}/provenance/messages?${query}`, { method: "GET", backendPath, signal: options.signal });
  },
  fetchHistory(roleId: number, offset = 0, limit = 50, backendPath?: string) {
    const query = new URLSearchParams({ role_id: String(roleId), offset: String(offset), limit: String(limit) });
    return request<MemoryHistoryPage>(`/memory/history?${query}`, { method: "GET", backendPath });
  },
  fetchDashboard(roleId: number, backendPath?: string) {
    return request<MemoryDashboard>("/memory/dashboard", {
      method: "POST",
      backendPath,
      body: { role_id: roleId },
    });
  },
  sync(roleId: number, companionName: string, force = false, backendPath?: string) {
    return request<{ status: string; short_term: number; long_term: number; processed: number }>("/memory/sync", {
      method: "POST",
      backendPath,
      body: { role_id: roleId, companion_name: companionName, force },
    });
  },
  generateDiary(roleId: number, companionName: string, force = true, backendPath?: string, targetDate?: string, enhanced = false) {
    return request<{ status: string; diary_id?: number; date?: string; reason?: string }>("/memory/generate-diary", {
      method: "POST",
      backendPath,
      body: { role_id: roleId, companion_name: companionName, force, ...(targetDate ? { target_date: targetDate } : {}), ...(enhanced ? { enhanced: true } : {}) },
    });
  },
  forgetMemory(id: number, roleId: number, backendPath?: string, expectedRevision?: string) {
    return request<{ forgotten: boolean; id: number; role_id: number; suppression_scope?: string }>("/memory/forget-entry", {
      method: "POST",
      backendPath,
      body: { id, role_id: roleId, ...(expectedRevision ? { expected_revision_id: expectedRevision } : {}) },
    });
  },
  updateMemory(
    id: number,
    payload: { role_id?: number; expected_revision_id?: string; summary?: string; title?: string; content?: string; tags?: string[]; importance?: number },
    backendPath?: string,
  ) {
    return request<MemoryRecord>("/memory/update-entry", {
      method: "POST",
      backendPath,
      body: { id, ...payload },
    });
  },
  getMemoryProvenance(id: number, roleId: number, backendPath?: string) {
    const query = `role_id=${encodeURIComponent(String(roleId))}`;
    return request<MemoryProvenance>(`/memory/entry/${id}/provenance?${query}`, {
      method: "GET",
      backendPath,
    });
  },
  setMemoryAction(
    id: number,
    roleId: number,
    action: MemoryAction,
    enabled = true,
    backendPath?: string,
  ) {
    return request<MemoryRecord>("/memory/entry-action", {
      method: "POST",
      backendPath,
      body: { id, role_id: roleId, action, enabled },
    });
  },
  getDiary(diaryId: number, backendPath?: string) {
    return request<{ content: string }>(`/memory/diary/${diaryId}`, {
      method: "GET",
      backendPath,
    });
  },
};

// ========== 角色相关 API ==========
