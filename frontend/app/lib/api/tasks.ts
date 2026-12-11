import { request, type SessionBoundRequestOptions } from "./core";
import type { WorkshopRecovery } from "~/features/role-workshop/taskRecovery";


export type TaskCenterStatus = "queued" | "working" | "cancelling" | "succeeded" | "failed" | "cancelled";
export type TaskCenterType =
  | "workshop"
  | "avatar"
  | "embedding"
  | "relationship"
  | "schedule"
  | "life"
  | "diary"
  | "contact"
  | "chat_reply"
  | "export_data"
  | "delete_account";

export type TaskCenterItem = {
  task_id: string;
  task_type: TaskCenterType;
  origin?: "cloud" | "other_device";
  status: TaskCenterStatus;
  title: string;
  role_id: number | null;
  role_name: string | null;
  diary_date?: string | null;
  progress_percentage: number | null;
  started_at_ms: number | null;
  finished_at_ms: number | null;
  dispatch_state?: "sent" | "not_sent" | "unknown" | null;
  fee_credits?: string | null;
  can_cancel: boolean;
  can_retry: boolean;
  destination: string | null;
  download_url?: string | null;
  status_message: string;
  error_message?: string | null;
  error_code?: string | null;
  error_detail?: string | null;
  result_summary?: string;
  recovery_action?: "view" | "regenerate";
};

export type TaskMemoryTraceItem = {
  index: number; memory_id: number | null; revision_operation: string | null;
  vector_operation: string; trace_status: string; before_status: string;
  unavailable_reason?: string;
  before: { title?: string; content?: string } | null;
  after: { title?: string; content?: string } | null;
  current_state: string; current_reason: string;
  locator: { role_id: number; memory_id: number; memory_type: string; view: string; destination: string } | null;
};
export type TaskMemoryTrace = {
  items: TaskMemoryTraceItem[]; recorded_items: number; unrecorded_items: number;
  identity_coverage: string; has_more: boolean; next_offset: number | null;
};

export type TaskCenterReport = {
  tasks: TaskCenterItem[];
  active_count: number;
  failed_count: number;
  has_more: boolean;
  next_cursor?: string | null;
  cloud_sync_stale?: boolean;
};

export type TaskCenterFilter = "all" | TaskCenterType;

export const taskCenterApi = {
  fetchMemoryTrace(taskId: string, roleId: number, offset: number, options: SessionBoundRequestOptions, backendPath?: string) {
    return request<TaskMemoryTrace>(`/tasks/embedding/${encodeURIComponent(taskId)}/memories?role_id=${roleId}&offset=${offset}&limit=50`, { method: "GET", backendPath, ...options });
  },
  fetchWorkshopRecovery(taskId: string, options: SessionBoundRequestOptions, backendPath?: string) {
    return request<WorkshopRecovery>(`/tasks/workshop/${encodeURIComponent(taskId)}/recovery`, {
      method: "GET", backendPath, ...options,
    });
  },
  restoreWorkshopCandidates(taskId: string, options: SessionBoundRequestOptions, backendPath?: string) {
    return request<WorkshopRecovery>(`/tasks/workshop/${encodeURIComponent(taskId)}/recovery?restore_candidates=1`, {
      method: "GET", backendPath, ...options,
    });
  },
  fetchReport(options: SessionBoundRequestOptions, backendPath?: string, taskType: TaskCenterFilter = "all", cursor?: string) {
    const query = new URLSearchParams();
    if (taskType !== "all") query.set("task_type", taskType);
    if (cursor) query.set("cursor", cursor);
    const path = query.size ? `/tasks?${query}` : "/tasks";
    return request<TaskCenterReport>(path, {
      method: "GET",
      backendPath,
      ...options,
    });
  },
  cancelWorkshop(taskId: string, options: SessionBoundRequestOptions, backendPath?: string) {
    return request<TaskCenterItem>(`/tasks/workshop/${encodeURIComponent(taskId)}/cancel`, {
      method: "POST",
      backendPath,
      ...options,
    });
  },
  retryEmbedding(taskId: string, options: SessionBoundRequestOptions, backendPath?: string) {
    return request<TaskCenterItem>(`/tasks/embedding/${encodeURIComponent(taskId)}/retry`, { method: "POST", backendPath, ...options });
  },
  cancelAvatar(taskId: string, options: SessionBoundRequestOptions, backendPath?: string) {
    return request<TaskCenterItem>(`/tasks/avatar/${encodeURIComponent(taskId)}/cancel`, { method: "POST", backendPath, ...options });
  },
  retryAvatar(taskId: string, options: SessionBoundRequestOptions, backendPath?: string) {
    return request<TaskCenterItem>(`/tasks/avatar/${encodeURIComponent(taskId)}/retry`, {
      method: "POST",
      backendPath,
      ...options,
    });
  },
};
