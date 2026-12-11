import { request, type SessionBoundRequestOptions } from "./core";
import type { RelationshipLifecycleOperation } from "~/features/relationship/relationshipLifecycleDomain";


export type RelationshipLifecyclePreview = {
  task_id: string;
  confirmation_token: string;
  expires_at_ms: number;
  op: RelationshipLifecycleOperation;
  role_id: number;
  role_name: string;
  irreversible: false;
  impact_items: Array<{
    effect: string;
    title?: string;
    detail?: string;
    tone?: string;
  }>;
};

export type RelationshipLifecycleResult = {
  task_id: string;
  op: RelationshipLifecycleOperation;
  status: "completed";
  role_id: number;
  role_name: string;
  status_message: string;
  destination: string;
  active_role_id?: number | null;
};


export const relationshipLifecycleApi = {
  previewEndRomantic(
    roleId: number,
    options: SessionBoundRequestOptions,
    backendPath?: string,
  ) {
    return request<RelationshipLifecyclePreview>("/relationship/lifecycle/preview", {
      method: "POST",
      backendPath,
      body: { op: "end_romantic", role_id: roleId },
      ...options,
    });
  },
  previewPauseProactive(
    roleId: number,
    options: SessionBoundRequestOptions,
    backendPath?: string,
  ) {
    return request<RelationshipLifecyclePreview>("/relationship/lifecycle/preview", {
      method: "POST",
      backendPath,
      body: { op: "pause_proactive", role_id: roleId },
      ...options,
    });
  },
  execute(
    taskId: string,
    confirmationToken: string,
    options: SessionBoundRequestOptions,
    backendPath?: string,
  ) {
    return request<RelationshipLifecycleResult>("/relationship/lifecycle/execute", {
      method: "POST",
      backendPath,
      body: {
        task_id: taskId,
        confirmation_token: confirmationToken,
      },
      ...options,
    });
  },
};
