import { createFreshDraft } from "./draftStore";
import { computeProfileHash } from "./hashUtils";
import { profileFromDraft } from "./workshopCreatePayload";
import { projectWorkshopProfile } from "./workshopProfileResult";
import { FIELD_ORDER, type FieldKey, type MemoryCandidatesData, type ProfileCandidatesData, type TaskState, type WorkshopDraft, type WorkshopRoleInput } from "./types";
import { formatDiagnosticDetail } from "~/lib/error-details-preference";
import { creditNumber, isZeroCredit } from "~/lib/usage-format";

export type WorkshopFailure = {
  label: string;
  error_code: string | null;
  official: boolean;
  request_id: string | null;
  parse_reason?: string | null;
  receipt?: {
    stage: string;
    http_status: number | null;
    settled_credits: string | null;
    result_available?: boolean;
    provider_error_code?: string | null;
    model_name?: string | null;
  };
};

export type WorkshopRecovery = {
  task_id: string;
  kind: "profile" | "memory";
  state: TaskState;
  input: WorkshopRoleInput;
  regeneration_context?: { background: string; field_value: string; revision: string };
  regenerate_field: FieldKey | null;
  source_profile_task_id: string | null;
  profile: ProfileCandidatesData | null;
  memories: MemoryCandidatesData | null;
  error_code: string;
  error_detail?: string | null;
  skip_search: boolean;
  failures?: WorkshopFailure[];
  can_restore_candidates?: boolean;
};

export function canRestoreWorkshopCandidates(draft: WorkshopDraft, recovery: WorkshopRecovery) {
  return recovery.can_restore_candidates === true && Boolean(draft.step1Result && !draft.step3Result
    && !draft.activeTask && !recoveryConflictsWithDraft(draft, recovery)
    && FIELD_ORDER.every(field => draft.step2.selections[field].value === (recovery.profile?.candidates_by_field[field]?.[0] ?? "")));
}

export function insertRestoredWorkshopCandidates(draft: WorkshopDraft, recovery: WorkshopRecovery): WorkshopDraft {
  const result = recovery.memories;
  if (!canRestoreWorkshopCandidates(draft, recovery) || !result?.memory_candidates.length) return draft;
  return installRecoveredMemories(draft, result);
}

function installRecoveredMemories(draft: WorkshopDraft, result: MemoryCandidatesData): WorkshopDraft {
  return {
    ...draft, stage: 3,
    step3Result: {
      memoryCandidates: result.memory_candidates, seedTagsInitial: result.seed_tags,
      profileHash: computeProfileHash(profileFromDraft(draft)),
    },
    step3: { ...draft.step3, seedTags: result.seed_tags },
  };
}

export function describeWorkshopFailure(failure: WorkshopFailure) {
  const { receipt, official, error_code: code } = failure;
  let reason = "这部分未生成可用候选。";
  if (code === "WS-3009") reason = "请求未发出。";
  else if (receipt?.stage === "entitlement_sync_pending") {
    reason = "当时套餐权益尚未同步，模型请求未发出。";
  } else if (receipt?.stage === "result_returned" || code === "WS-3012") {
    reason = "模型已返回，但输出格式不符合要求，本机未保存可用候选。";
  } else if (receipt?.stage === "provider_model_not_found") {
    reason = "配置的模型不可用或已下线，请联系管理员核对模型配置。";
  } else if (receipt?.stage === "provider_no_channel") {
    reason = "当前暂无可用的模型服务线路，请稍后重试。";
  } else if (receipt?.stage === "provider_quota") {
    reason = "模型服务当前可用额度不足，请检查套餐余额或稍后重试。";
  } else if (receipt?.stage === "provider_auth_failed") {
    reason = "模型服务认证或权限异常，请联系管理员检查连接配置。";
  } else if (receipt?.stage === "provider_rate_limited") {
    reason = "模型服务请求过于频繁，请稍后重试。";
  } else if (receipt?.stage === "provider_content_blocked") {
    reason = "生成请求未通过模型内容审核。";
  } else if (receipt?.stage === "provider_bad_request") {
    reason = "模型请求参数不被支持，请检查模型配置后重试。";
  } else if (receipt?.stage === "provider_server_error" || (receipt?.stage === "provider_error" && receipt.http_status)) {
    reason = "模型服务处理异常，生成未完成，请稍后重试。";
  } else if (receipt?.stage === "result_unconfirmed" || code === "WS-3010") {
    reason = "模型是否完成处理，暂时无法确认。";
  } else if (receipt?.stage === "request_failed" || code === "WS-3011") {
    reason = "平台模型请求未成功，请稍后重试。";
  } else if (official) {
    reason = "本机未保存可用候选，目前无法确认失败环节。";
  }

  const detail = formatDiagnosticDetail({
    errorCode: code,
    httpStatus: receipt?.http_status,
    stage: receipt?.stage,
    providerErrorCode: receipt?.provider_error_code,
    parseReason: failure.parse_reason,
    modelName: receipt?.model_name,
    requestId: failure.request_id,
  });

  const amount = receipt?.settled_credits;
  if (code === "WS-3009" || (typeof amount === "string" && isZeroCredit(amount))) {
    return { reason, billing: "确认本次未扣费。", unsettled: false, detail };
  }
  if (typeof amount === "string" && !amount.trimStart().startsWith("-")) {
    try {
      const truncated = creditNumber(amount);
      const billing = truncated === "0" ? "本次已扣不足 0.01 credits。" : `本次已扣 ${truncated} credits。`;
      return { reason, billing, unsettled: false, detail };
    } catch {
      // 无效金额与尚未收到金额时使用相同的费用状态。
    }
  }
  return { reason, billing: official ? "费用尚未确认。" : "", unsettled: official, detail };
}

export function recoveryConflictsWithDraft(draft: WorkshopDraft, recovery: WorkshopRecovery): boolean {
  if (draft.creationReceipt) return true;
  if (draft.activeTask && draft.activeTask.taskId !== recovery.task_id) return true;
  const hasProgress = Boolean(draft.name.trim() || draft.sourceWork.trim() || draft.step1Result);
  return hasProgress && (draft.name.trim() !== recovery.input.name.trim()
    || draft.sourceWork.trim() !== recovery.input.sourceWork.trim() || draft.immersion !== recovery.input.immersion);
}

/** 优先保留同角色的本机编辑；无草稿时恢复服务端输入与已生成内容。 */
export function recoverWorkshopDraft(current: WorkshopDraft, recovery: WorkshopRecovery): WorkshopDraft {
  const sameDraft = !recoveryConflictsWithDraft(current, recovery) && Boolean(current.step1Result);
  let next: WorkshopDraft = sameDraft ? { ...current, activeTask: null } : { ...createFreshDraft(), ...recovery.input };
  if (!sameDraft && recovery.profile) {
    const data = recovery.profile;
    next = { ...next, stage: 2, ...projectWorkshopProfile(data, recovery.input, {
      summaries: data.summaries_by_field ?? { background: [], speech_pattern: [], world_setting: [], extra_rules: [] },
      warnings: data.warnings, sourceTaskId: recovery.source_profile_task_id ?? undefined,
    }) };
  }
  if (!sameDraft && recovery.memories && next.step1Result) {
    next = installRecoveredMemories(next, recovery.memories);
  }
  if (["pending", "running", "cancelling"].includes(recovery.state)) {
    const intent = recovery.kind === "memory"
      ? { kind: "memory" as const, profile: profileFromDraft(next), profileHash: computeProfileHash(profileFromDraft(next)) }
      : recovery.regenerate_field && next.step1Result
        ? { kind: "field" as const, field: recovery.regenerate_field,
            ...(recovery.regeneration_context ? { snapshot: {
              background: recovery.regeneration_context.background,
              fieldValue: recovery.regeneration_context.field_value,
              revision: recovery.regeneration_context.revision,
              ...recovery.input, creationToken: next.creationToken,
            } } : {}) }
        : { kind: "profile" as const, input: { ...recovery.input, skipSearch: recovery.skip_search } };
    next.activeTask = current.activeTask?.taskId === recovery.task_id ? current.activeTask
      : { taskId: recovery.task_id, taskKind: recovery.kind, intent };
  }
  return next;
}
