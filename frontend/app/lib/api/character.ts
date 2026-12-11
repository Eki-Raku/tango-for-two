import { request } from "./core";

export type CompanionLifeSnapshot = {
  role_id: number;
  role_local_time: string;
  presence_state: "available" | "occupied" | "quiet" | "away";
  current_activity: string | null;
  current_activity_until: string | null;
  current_concern: string | null;
  latest_episode_summary: string | null;
  next_life_anchor: string | null;
  relationship_stage: string;
  life_planning_budget_paused?: boolean;
  life_activity?: {
    blocked_reason?: string | null;
    activity_key: string;
    title: string;
    description: string | null;
    status: string;
    activity_kind?: "daily_life" | "interest_candidate" | "interest_project";
    interest_enabled?: boolean;
    current_step: {
      seq: number;
      title: string;
      detail: string | null;
      plan_date: string;
      plan_window_start: string | null;
      plan_window_end: string | null;
      status: string;
      outcome: string | null;
      result_summary: string | null;
      processed_local_date: string | null;
      processed_local_time: string | null;
    } | null;
    latest_result: {
      seq: number;
      title: string;
      outcome: string | null;
      summary: string;
      processed_local_date: string | null;
      processed_local_time: string | null;
      result_suppressed: boolean;
    } | null;
    next_step: {
      title: string;
      plan_date: string;
      window_start: string | null;
      window_end: string | null;
    } | null;
  } | null;
  freshness: {
    status: "fresh" | "recent" | "stale" | "unknown";
    as_of: string | null;
    age_seconds: number | null;
  };
  provenance: Array<{
    field: string;
    source_type: string;
    source_id: number;
  }>;
};

export const characterApi = {
  lifeSnapshot(characterId: number, backendPath?: string, options: { signal?: AbortSignal; expectedSessionId?: string } = {}) {
    return request<CompanionLifeSnapshot>(`/character/${characterId}/life-snapshot`, {
      method: "GET",
      backendPath,
      ...options,
    });
  },
};
