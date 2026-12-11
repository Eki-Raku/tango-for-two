import { roleApi, rawWorkshopFetch, requestForm, request } from "~/lib/api";
import { ApiError, isApiError } from "~/lib/api-error";

import type {
  StartMemoryInput,
  StartProfileInput,
  TaskEnvelope,
  VisualReference,
  WorkshopCreateData,
  WorkshopCreatePayload,
  WorkshopEnvelope,
} from "./types";

// Backend wraps the workshop envelope inside the ReturnResult shape:
//   { code, msg, data: WorkshopEnvelope<T>, trace_id }
// This client unwraps the outer ReturnResult and returns the inner envelope.
type ReturnResultEnvelope<T> = {
  code: number;
  msg: string;
  data: WorkshopEnvelope<T>;
  trace_id: string | null;
};

type AppearanceReferenceUploadData = {
  reference: VisualReference;
};

/** 本机创建回执也须核对角色仍存在，不能用缓存激活已删除的角色。 */
export async function confirmCreatedRole(roleId: number, backendPath?: string) {
  try {
    await roleApi.fetchDetail(roleId, backendPath);
  } catch (error) {
    if (isApiError(error) && error.errorCode === "COMMON-9001") {
      throw new ApiError({ errorCode: "COMMON-9007", httpStatus: 410, userMessage: "角色已删除" });
    }
    throw error;
  }
}

async function workshopRequest<T>(
  path: string,
  method: "GET" | "POST",
  body?: unknown,
): Promise<WorkshopEnvelope<T>> {
  const wrapped = await rawWorkshopFetch<ReturnResultEnvelope<T>>(`/character/workshop/${path}`, { method, body });
  return wrapped.data;
}

export const workshopApi = {
  create(payload: WorkshopCreatePayload) {
    return workshopRequest<WorkshopCreateData>("create", "POST", payload);
  },
  startProfileTask(input: StartProfileInput) {
    return workshopRequest<TaskEnvelope>("profile-candidates/start", "POST", {
      name: input.name,
      source_work: input.sourceWork,
      immersion: input.immersion,
      skip_search: input.skipSearch === true,
      regenerate_field: input.regenerateField,
      source_profile_task_id: input.sourceProfileTaskId,
      regeneration_context: input.regenerationContext ? {
        background: input.regenerationContext.background,
        field_value: input.regenerationContext.fieldValue,
        revision: input.regenerationContext.revision,
      } : undefined,
    });
  },
  startMemoryTask(input: StartMemoryInput) {
    return workshopRequest<TaskEnvelope>("memory-candidates/start", "POST", {
      single: input.single === true,
      existing_memories: input.existingMemories,
      name: input.name,
      source_work: input.sourceWork,
      immersion: input.immersion,
      profile: input.profile,
    });
  },
  uploadAppearanceReference(file: File) {
    const formData = new FormData();
    formData.append("file", file);
    return requestForm<WorkshopEnvelope<AppearanceReferenceUploadData>>(
      "/character/workshop/appearance/reference",
      formData,
    );
  },
  getTask(taskId: string) {
    return workshopRequest<TaskEnvelope>(`tasks/${encodeURIComponent(taskId)}`, "GET");
  },
  cancelTask(taskId: string) {
    return workshopRequest<TaskEnvelope>(`tasks/${encodeURIComponent(taskId)}/cancel`, "POST", {});
  },
  skipSearch(taskId: string) {
    return workshopRequest<TaskEnvelope>(`tasks/${encodeURIComponent(taskId)}/skip-search`, "POST", {});
  },
  fetchWaitingTips(backendPath?: string, signal?: AbortSignal) {
    return request<{ items?: unknown[]; version?: string }>("/public/workshop-tips", {
      skipAuth: true,
      backendPath,
      signal,
    });
  },
};
