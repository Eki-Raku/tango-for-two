// Role 域 API：角色 CRUD、关系状态读取、预设角色与头像生成任务。
// 类型契约拆至 ./role.types，本文件显式再导出全部类型（消费方经 ~/lib/api barrel 引用）。
import { request, requestForm } from "./core";
export type {
  RoleMediaOptions,
  RoleMediaResponse,
  RoleListItem,
  PresetRolePalette,
  PresetRoleChoice,
  BasePoint,
  EventDelta,
  RoleFieldSummaries,
  VisualReferenceEvidence,
  RoleDetail,
  RoleVisualReferencesResponse,
  RoleSticker,
  RelationshipTrack,
  RelationshipStage,
  RelationshipTrackContext,
  RelationshipSummarySource,
  RelationshipSummary,
  RelationshipAggregate,
  RelationshipEvidenceProbe,
  RelationshipPolicy,
  RelationshipStageContract,
  RelationshipStageExplanation,
  RelationshipHealth,
  RelationshipStageDiagnostics,
  RelationshipPolicyResponse,
  RelationshipCognitionItem,
  RelationshipCognitionProjection,
  RelationshipCognitionSection,
  RelationshipCognitionAuditItem,
  RelationshipBeliefHistoryItem,
  RelationshipCognitionManagement,
  RelationshipBeliefHistory,
  AvatarGenerationTask,
} from "./role.types";
import type {
  RoleMediaOptions,
  RoleMediaResponse,
  RoleListItem,
  PresetRoleChoice,
  RoleDetail,
  RoleVisualReferencesResponse,
  RoleSticker,
  RelationshipAggregate,
  RelationshipPolicyResponse,
  RelationshipCognitionSection,
  RelationshipCognitionManagement,
  RelationshipBeliefHistory,
  AvatarGenerationTask,
} from "./role.types";

export type RoleDeletionConfirmation = {
  confirmation: string;
  remote_role: string;
  wait_seconds: number;
};

export const roleApi = {
  fetchList(backendPath?: string) {
    return request<RoleListItem[]>("/role/list", {
      method: "GET",
      backendPath,
    });
  },
  fetchDetail(roleId: number, backendPath?: string) {
    return request<RoleDetail>("/role/detail", {
      method: "POST",
      backendPath,
      body: { role_id: roleId },
    });
  },
  save(payload: Partial<RoleDetail>, backendPath?: string) {
    return request<RoleDetail>("/role/save", {
      method: "POST",
      backendPath,
      body: payload,
    });
  },
  fetchPersonality(roleId: number, backendPath?: string) {
    return request<Pick<RoleDetail, "base_point" | "event_deltas" | "debug_revision">>(`/role/${roleId}/personality-debug`, { method: "GET", backendPath });
  },
  savePersonality(roleId: number, body: Partial<Pick<RoleDetail, "base_point" | "event_deltas">> & { revision?: string }) {
    return request<{ role_id: number; debug_revision?: string }>(`/role/${roleId}/personality-debug`, { method: "PUT", body });
  },
  prepareDeletion(roleId: number, backendPath: string, sessionId: string) {
    return request<RoleDeletionConfirmation>("/role/delete/prepare", {
      method: "POST", backendPath, expectedSessionId: sessionId,
      body: { role_id: roleId },
    });
  },
  cancelDeletion(proof: RoleDeletionConfirmation, backendPath: string, sessionId: string) {
    return request<null>("/role/delete/cancel", {
      method: "POST", backendPath, expectedSessionId: sessionId, body: proof,
    });
  },
  delete(roleId: number, backendPath?: string, proof?: RoleDeletionConfirmation | null, sessionId?: string) {
    return request<{ deleted: boolean; cleanup_pending: boolean } | null>("/role/delete", {
      method: "POST", backendPath, expectedSessionId: sessionId,
      body: { role_id: roleId, ...proof },
    });
  },
  startAvatarGeneration(roleId: number, backendPath?: string) {
    return request<AvatarGenerationTask>("/role/avatar/generate/start", {
      method: "POST",
      backendPath,
      body: { role_id: roleId },
    });
  },
  fetchAvatarGenerationStatus(roleId?: number, backendPath?: string, signal?: AbortSignal) {
    const query = roleId ? `?role_id=${encodeURIComponent(String(roleId))}` : "";
    return request<AvatarGenerationTask[]>(`/role/avatar/generate/status${query}`, {
      method: "GET",
      backendPath,
      signal,
    });
  },
  uploadImages(roleId: number, portraitFile: File, avatarFile: File, backendPath?: string, options: RoleMediaOptions = {}) {
    const formData = new FormData();
    formData.append("role_id", String(roleId));
    formData.append("portrait_file", portraitFile);
    formData.append("avatar_file", avatarFile);
    if (options.mediaRevision !== undefined) formData.append("media_revision", String(options.mediaRevision));
    if (options.originalAssetId) formData.append("original_asset_id", options.originalAssetId);
    if (options.operationId) formData.append("operation_id", options.operationId);
    if (options.originalFile) formData.append("original_file", options.originalFile);
    return requestForm<RoleMediaResponse>("/role/avatar", formData, {
      backendPath,
    });
  },
  uploadVisualReference(roleId: number, file: File, backendPath?: string) {
    const formData = new FormData();
    formData.append("role_id", String(roleId));
    formData.append("reference_file", file);
    return requestForm<RoleVisualReferencesResponse>("/role/visual-reference", formData, {
      backendPath,
    });
  },
  deleteVisualReference(roleId: number, url: string, backendPath?: string) {
    return request<RoleVisualReferencesResponse>("/role/visual-reference/delete", {
      method: "POST",
      backendPath,
      body: { role_id: roleId, url },
    });
  },
  fetchStickers(roleId: number, backendPath?: string) {
    return request<RoleSticker[]>(`/role/${roleId}/stickers`, {
      method: "GET",
      backendPath,
    });
  },
  uploadSticker(roleId: number, file: File, backendPath?: string) {
    const formData = new FormData();
    formData.append("sticker", file);
    return requestForm<RoleSticker>(`/role/${roleId}/stickers`, formData, {
      backendPath,
    });
  },
  reorderStickers(roleId: number, stickerIds: number[], backendPath?: string) {
    return request<RoleSticker[]>(`/role/${roleId}/stickers/order`, {
      method: "PUT",
      backendPath,
      body: { sticker_ids: stickerIds },
    });
  },
  deleteSticker(roleId: number, stickerId: number, backendPath?: string) {
    return request<RoleSticker[]>(`/role/${roleId}/stickers/${stickerId}`, {
      method: "DELETE",
      backendPath,
    });
  },
  deleteAvatar(roleId: number, backendPath?: string) {
    return request<null>("/role/avatar/delete", {
      method: "POST",
      backendPath,
      body: { role_id: roleId },
    });
  },

};

export const relationshipApi = {
  fetchAggregate(roleId: number, backendPath?: string) {
    return request<RelationshipAggregate | null>(`/character/${roleId}/bond`, {
      method: "GET",
      backendPath,
    });
  },
  fetchPolicy(roleId: number, backendPath?: string) {
    return request<RelationshipPolicyResponse>(`/relationship/policy?role_id=${encodeURIComponent(String(roleId))}`, {
      method: "GET",
      backendPath,
    });
  },
  enableIntimacy(roleId: number, backendPath?: string, expected?: { lineageId: string; boundaryVersion: number }) {
    return request<RelationshipPolicyResponse>("/relationship/intimacy", {
      method: "PUT",
      backendPath,
      body: {
        role_id: roleId,
        allow_intimate_relationship: true,
        ...(expected && { expected_lineage_id: expected.lineageId, expected_boundary_version: expected.boundaryVersion }),
      },
    });
  },
  fetchCognition(roleId: number, backendPath?: string) {
    return request<RelationshipCognitionManagement>(
      `/relationship/cognition?role_id=${encodeURIComponent(String(roleId))}`,
      {
        method: "GET",
        backendPath,
      },
    );
  },
  fetchCognitionHistory(roleId: number, backendPath?: string) {
    return request<RelationshipBeliefHistory>(
      `/relationship/cognition/history?role_id=${encodeURIComponent(String(roleId))}`,
      {
        method: "GET",
        backendPath,
      },
    );
  },
  correctCognition(
    roleId: number,
    input: {
      section: RelationshipCognitionSection;
      key: string;
      summary: string;
      expectedRevision: number;
    },
    backendPath?: string,
  ) {
    return request<RelationshipCognitionManagement>("/relationship/cognition/correct", {
      method: "POST",
      backendPath,
      body: {
        role_id: roleId,
        section: input.section,
        key: input.key,
        summary: input.summary,
        expected_revision: input.expectedRevision,
      },
    });
  },
  forgetCognition(
    roleId: number,
    input: {
      section: RelationshipCognitionSection;
      key: string;
      expectedRevision: number;
    },
    backendPath?: string,
  ) {
    return request<RelationshipCognitionManagement>("/relationship/cognition/forget", {
      method: "POST",
      backendPath,
      body: {
        role_id: roleId,
        section: input.section,
        key: input.key,
        expected_revision: input.expectedRevision,
      },
    });
  },
  confirmCognitionHypothesis(
    roleId: number,
    input: {
      key: string;
      targetSection: RelationshipCognitionSection;
      summary: string;
      expectedRevision: number;
    },
    backendPath?: string,
  ) {
    return request<RelationshipCognitionManagement>(
      "/relationship/cognition/hypotheses/confirm",
      {
        method: "POST",
        backendPath,
        body: {
          role_id: roleId,
          key: input.key,
          target_section: input.targetSection,
          summary: input.summary,
          expected_revision: input.expectedRevision,
        },
      },
    );
  },
  undoCognitionAction(
    roleId: number,
    actionId: string,
    expectedRevision: number,
    backendPath?: string,
  ) {
    return request<RelationshipCognitionManagement>(
      `/relationship/cognition/audit/${encodeURIComponent(actionId)}/undo`,
      {
        method: "POST",
        backendPath,
        body: {
          role_id: roleId,
          expected_revision: expectedRevision,
        },
      },
    );
  },
};

export const presetRoleApi = {
  fetchList(backendPath?: string) {
    return request<PresetRoleChoice[]>("/role/preset", {
      method: "GET",
      backendPath,
    });
  },
};
