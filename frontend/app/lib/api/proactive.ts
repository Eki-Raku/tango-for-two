import { request, type PushPreviewLevel, type SessionBoundRequestOptions } from "./core";

export type ProactiveFrequency = "standard" | "balanced" | "low";

export type RelationshipPreference = { allow_intimate_relationship: boolean; lineage_id: string | null; boundary_version: number };

export type RoleProactivePreferences = {
  role_id: number;
  enabled: boolean;
  frequency: ProactiveFrequency;
  quiet_hours_enabled: boolean;
  quiet_hours_start: string;
  quiet_hours_end: string;
  relationship?: RelationshipPreference;
  profile_revision?: number;
};

export type ProactivePreferences = RoleProactivePreferences & {
  push_preview_level: PushPreviewLevel;
  desktop_online_suppresses_mobile?: boolean;
};

export type ProactiveFeedbackAction =
  | "less_like_this"
  | "suppress_source"
  | "reduce_today"
  | "pause";

export type ProactiveFeedbackRequest = {
  role_id: number;
  proactive_event_id: number;
  chapter_id: number;
  action: ProactiveFeedbackAction;
};

export type ProactiveFeedbackResponse = ProactiveFeedbackRequest & {
  status: string;
};

export const proactiveApi = {
  fetchPreferences(roleId: number, backendPath?: string, options?: SessionBoundRequestOptions) {
    return request<ProactivePreferences>(`/proactive/preferences?role_id=${encodeURIComponent(String(roleId))}`, {
      method: "GET",
      backendPath,
      ...options,
    });
  },
  updatePreferences(preferences: RoleProactivePreferences & { allow_intimate_relationship?: true; expected_lineage_id?: string | null; expected_boundary_version?: number; expected_profile_revision?: number }, backendPath?: string) {
    return request<ProactivePreferences>("/proactive/preferences", {
      method: "PUT",
      backendPath,
      body: preferences,
    });
  },
  submitFeedback(feedback: ProactiveFeedbackRequest, backendPath?: string) {
    return request<ProactiveFeedbackResponse>("/proactive/feedback", {
      method: "POST",
      backendPath,
      body: feedback,
    });
  },
};
