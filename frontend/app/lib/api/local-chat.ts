import { invoke } from "@tauri-apps/api/core";
import { normalizeBackendScope } from "~/lib/runtime-config-core";
import {
  assertNativeIdentityUnchanged,
  awaitNativeIdentity,
  type NativeIdentity,
} from "./transport";
import { SSE_EVENT_TYPES, type RawSseEvent } from "~/sse/eventTypes";
import { fileAsBase64 } from "./local-role";

export type LocalChatEvent = { event_id: number; event_type: string; data: Record<string, unknown> };
export type LocalChatFeedCursor = { chat: number; proactive: number };
export type LocalChatEventsQuery = { tail: true } | { feed: LocalChatFeedCursor }
  | { role_id?: number; chapter_id?: number; after_event_id?: number; limit?: number; proactive?: boolean };

const chatPostOperations = new Map([
  ["/chat/history", "history"],
  ["/chat/history/search", "history_search"],
  ["/chat/history/days", "history_days"],
  ["/chat/active-reply", "active_reply"],
  ["/chat/stop", "stop"],
  ["/chat/typing", "typing"],
  ["/chat/message/delete-failed", "delete_failed"],
  ["/memory/sync", "consolidate_memory"],
  ["/memory/dashboard", "memory_dashboard"],
  ["/memory/entry-action", "memory_control"],
  ["/memory/update-entry", "correct_memory"],
  ["/memory/forget-entry", "forget_memory"],
  ["/memory/generate-diary", "generate_diary"],
  ["/proactive/feedback", "proactive_feedback"],
  ["/schedule/calendar/ensure", "schedule_month_ensure"],
  ["/schedule/today/ensure", "schedule_ensure"],
  ["/schedule/role/background", "shared_background"],
  ["/role/avatar/generate/start", "workshop_avatar_start_raw"],
]);

const workshopPostOperations = new Map([
  ["/character/workshop/avatar/start", "workshop_avatar_start"],
  ["/character/workshop/create", "workshop_create"],
  ["/character/workshop/profile-candidates/start", "workshop_profile_start"],
  ["/character/workshop/memory-candidates/start", "workshop_memory_start"],
]);

export function resolveLocalWorkshopRequest(method: string, path: string, body: unknown) {
  const write = method === "POST" ? workshopPostOperations.get(path) : undefined;
  if (write) return { operation: write, payload: body };
  const match = /^\/character\/workshop\/tasks\/([a-f0-9]{32})(?:\/(cancel|skip-search))?$/.exec(path);
  if (!match) return null;
  const [, taskId, action] = match;
  const operation = method === "GET" && !action ? "workshop_task"
    : method === "POST" && action === "cancel" ? "workshop_cancel"
    : method === "POST" && action === "skip-search" ? "workshop_skip_search" : null;
  return operation ? { operation, payload: { task_id: taskId } } : null;
}

export function resolveLocalChatRequest(method: string, path: string, body: unknown) {
  const write = method === "POST" ? chatPostOperations.get(path) : undefined;
  if (write) return { operation: write, payload: body };
  const [routePath, query] = path.split("?");
  if (method === "GET" && routePath === "/memory/history") {
    const params = new URLSearchParams(query);
    return { operation: "memory_history", payload: {
      role_id: Number(params.get("role_id")),
      offset: Number(params.get("offset") ?? 0),
      limit: Number(params.get("limit") ?? 50),
    } };
  }
  const provenance = /^\/memory\/entry\/([1-9]\d*)\/provenance$/.exec(routePath);
  if (method === "GET" && provenance) return { operation: "memory_provenance", payload: {
    id: Number(provenance[1]), role_id: Number(new URLSearchParams(query).get("role_id")),
  } };
  const sourceMemory = /^\/memory\/entry\/([1-9]\d*)\/provenance\/memories$/.exec(routePath);
  if (method === "GET" && sourceMemory) {
    const params = new URLSearchParams(query);
    return { operation: "memory_source_page", payload: {
      id: Number(sourceMemory[1]), role_id: Number(params.get("role_id")),
      lineage_id: params.get("lineage_id"), revision_id: params.get("revision_id"),
      after_index: Number(params.get("after_index")), limit: params.has("limit") ? Number(params.get("limit")) : null,
      snapshot: params.get("snapshot"),
    } };
  }
  const sourceMessages = /^\/memory\/entry\/([1-9]\d*)\/provenance\/messages$/.exec(routePath);
  if (method === "GET" && sourceMessages) {
    const params = new URLSearchParams(query);
    return { operation: "memory_source_messages", payload: {
      id: Number(sourceMessages[1]), role_id: Number(params.get("role_id")),
      lineage_id: params.get("lineage_id"), revision_id: params.get("revision_id"),
      after_id: Number(params.get("after_id") ?? 0),
      limit: params.has("limit") ? Number(params.get("limit")) : null,
      snapshot: params.get("snapshot"),
    } };
  }
  if (method === "GET" && routePath === "/memory/diaries") {
    const params = new URLSearchParams(query);
    return { operation: "read_diaries", payload: {
      role_id: Number(params.get("role_id")), month: params.get("month"), date: params.get("date"),
    } };
  }
  const diaryEntry = /^\/memory\/diary\/([1-9]\d*)$/.exec(routePath);
  if (method === "GET" && diaryEntry) {
    return { operation: "read_diary_entry", payload: { id: Number(diaryEntry[1]) } };
  }
  const [contactPath, contactQuery] = path.split("?");
  const contactOperation = contactPath === "/proactive/preferences"
    ? ["contact_preferences", "save_contact_preferences"]
    : contactPath === "/proactive/sharing-capability" ? ["sharing_status", "save_sharing"]
    : contactPath === "/proactive/interest-project" ? ["interest_status", "save_interest"]
    : contactPath === "/proactive/deep-recall" ? ["deep_recall_status", "save_deep_recall"]
    : contactPath === "/proactive/life-intensity" ? ["life_intensity", "save_life_intensity"] : null;
  if (contactOperation && method === "PUT") {
    return { operation: contactOperation[1], payload: body };
  }
  if (contactOperation && method === "GET") {
    const roleId = Number(new URLSearchParams(contactQuery).get("role_id"));
    return { operation: contactOperation[0], payload: { role_id: roleId } };
  }
  if (method === "GET" && routePath === "/proactive/cost-estimate") {
    return { operation: "capability_cost_reference", payload: { role_id: Number(new URLSearchParams(query).get("role_id")) } };
  }
  const parseEmbeddingTaskId = (rawId: string): string | null => {
    if (!rawId || /%2[fF]|%5[cC]/.test(rawId)) return null;
    try {
      const taskId = decodeURIComponent(rawId);
      if (!taskId || taskId.includes("/") || taskId.includes("\\") || taskId === "." || taskId === "..") return null;
      return taskId;
    } catch {
      return null;
    }
  };
  if (method === "POST") {
    const cancel = /^\/tasks\/workshop\/([a-f0-9]{32})\/cancel$/.exec(path);
    if (cancel) return { operation: "workshop_cancel_from_tasks", payload: { task_id: cancel[1] } };
    const cancelAvatar = /^\/tasks\/avatar\/([a-f0-9]{32})\/cancel$/.exec(path);
    if (cancelAvatar) return { operation: "workshop_avatar_cancel", payload: { task_id: cancelAvatar[1] } };
    const retry = /^\/tasks\/avatar\/([a-f0-9]{32})\/retry$/.exec(path);
    if (retry) return { operation: "workshop_avatar_retry", payload: { task_id: retry[1] } };
    const embeddingRetry = /^\/tasks\/embedding\/([^/]+)\/retry$/.exec(path);
    if (embeddingRetry) {
      const taskId = parseEmbeddingTaskId(embeddingRetry[1]);
      if (taskId) return { operation: "embedding_retry", payload: { task_id: taskId } };
    }
  }
  if (method === "GET" && path.split("?")[0] === "/role/avatar/generate/status") {
    const roleId = new URLSearchParams(path.split("?")[1]).get("role_id");
    return { operation: "workshop_avatar_status", payload: { role_id: roleId === null ? null : Number(roleId) } };
  }
  if (method === "GET") {
    const [route, query] = path.split("?");
    const embeddingMemories = /^\/tasks\/embedding\/([^/]+)\/memories$/.exec(route);
    if (embeddingMemories) {
      const taskId = parseEmbeddingTaskId(embeddingMemories[1]);
      if (taskId) {
        const params = new URLSearchParams(query);
        return {
          operation: "embedding_memories",
          payload: {
            task_id: taskId,
            role_id: Number(params.get("role_id")),
            offset: Number(params.get("offset") ?? 0),
            limit: Number(params.get("limit") ?? 50),
          },
        };
      }
    }
    const workshop = /^\/tasks\/workshop\/([a-f0-9]{32})\/recovery$/.exec(route);
    if (workshop) {
      const payload = new URLSearchParams(query).get("restore_candidates") === "1"
        ? { task_id: workshop[1], restore_candidates: true }
        : { task_id: workshop[1] };
      return { operation: "workshop_recovery", payload };
    }
    const lifeRole = /^\/character\/([1-9]\d*)\/life-snapshot$/.exec(route);
    if (lifeRole) return { operation: "life_snapshot", payload: { role_id: Number(lifeRole[1]) } };
    const operation = route === "/schedule/today" ? "schedule_today"
      : route === "/schedule/day" ? "schedule_day"
      : route === "/schedule/calendar" ? "schedule_month" : null;
    if (operation) {
      const params = new URLSearchParams(query);
      return { operation, payload: { role_id: Number(params.get("role_id")),
        date: params.get("date"), month: params.get("month") } };
    }
  }
  if (method === "POST" && path === "/chat/send") {
    const fields = body as Record<string, unknown>;
    // Native generation selects and revalidates citations from its owned database.
    const payload = { ...fields };
    delete payload.device_memory_recall;
    return { operation: fields?.retry_job_id != null ? "retry_reply" : "send", payload };
  }
  if (method === "GET" && path === "/chat/unread-summary") return { operation: "unread_summary", payload: {} };
  if (method === "GET" && (path === "/tasks" || path.startsWith("/tasks?"))) {
    const params = new URLSearchParams(path.split("?")[1]);
    return { operation: "task_report", payload: {
      task_type: params.get("task_type") || "all", cursor: params.get("cursor"),
    } };
  }
  return null;
}

export async function resolveLocalChatUpload(path: string, form: FormData) {
  if (path === "/character/workshop/appearance/reference") {
    const file = form.get("file");
    if (!(file instanceof File) || file.size > 5 * 1024 * 1024) throw new Error("参考图不可用或超过 5 MiB");
    return { operation: "workshop_reference_upload", payload: {
      name: file.name, content: await fileAsBase64(file),
    } };
  }
  if (path !== "/chat/photos") return null;
  const photo = form.get("photo");
  if (!(photo instanceof File) || photo.size > 5 * 1024 * 1024) throw new Error("照片不可用或超过 5 MiB");
  return { operation: "upload_photo", payload: {
    role_id: Number(form.get("role_id")), name: photo.name, content: await fileAsBase64(photo),
  } };
}

export async function localChatCall<T>(
  request: { operation: string; payload: unknown } | { events: LocalChatEventsQuery },
  backendPath: string,
  sessionId: string,
  signal?: AbortSignal,
  pinnedIdentity?: NativeIdentity,
): Promise<T> {
  const backendScope = normalizeBackendScope(backendPath);
  const identity = await awaitNativeIdentity({ backendScope, sessionId, signal, pinnedIdentity });
  const result = "events" in request
    ? await invoke<T>("local_chat_events_since", { payload: request.events, identity })
    : await invoke<T>("local_chat_operation", { ...request, identity });
  await assertNativeIdentityUnchanged(identity, backendScope, sessionId, signal);
  return result;
}

const localEventTypes: Readonly<Record<string, string>> = {
  humanized_typing: SSE_EVENT_TYPES.humanizedReplyTyping,
  proactive_message: SSE_EVENT_TYPES.proactiveMessage,
  humanized_message: SSE_EVENT_TYPES.humanizedReplyPart,
  humanized_failed: SSE_EVENT_TYPES.humanizedReplyFailed,
  humanized_stopped: SSE_EVENT_TYPES.humanizedReplyStopped,
};

export function localChatEventFrame(event: LocalChatEvent, accountId: string): RawSseEvent | null {
  const uncertain = event.event_type === "humanized_finished" && event.data.status === "uncertain";
  const silenced = event.event_type === "humanized_finished"
    && event.data.status === "completed"
    && Number(event.data.part_count) === 0;
  const type = uncertain
    ? SSE_EVENT_TYPES.humanizedReplyStopped
    : silenced
      ? SSE_EVENT_TYPES.humanizedReplySilenced
      : localEventTypes[event.event_type];
  if (!type || !Number.isSafeInteger(event.event_id) || event.event_id <= 0) return null;
  const id = `${type === SSE_EVENT_TYPES.proactiveMessage ? "local-proactive" : "local-chat"}:${event.event_id}`;
  return { event: type, id, data: JSON.stringify({
    schema_version: 2, account_id: accountId, event_id: id, event_type: type,
    payload: uncertain ? { ...event.data, reason: "local_result_uncertain" } : event.data,
  }) };
}

export const LOCAL_CHAT_ROLE_EVENT = "t2:local-chat-role";

function localRoleKey(backendPath: string, accountId: string): string {
  return `t2:local-chat-role:${JSON.stringify([normalizeBackendScope(backendPath), accountId])}`;
}

export function readLocalChatRole(backendPath: string, accountId: string): number {
  try { return Number(localStorage.getItem(localRoleKey(backendPath, accountId))) || 0; }
  catch { return 0; }
}

export function rememberLocalChatRole(backendPath: string, accountId: string, roleId: number): void {
  try { localStorage.setItem(localRoleKey(backendPath, accountId), String(roleId)); }
  catch { /* The event still updates the active in-memory view. */ }
  window.dispatchEvent(new CustomEvent(LOCAL_CHAT_ROLE_EVENT, { detail: { backendPath, accountId, roleId } }));
}
