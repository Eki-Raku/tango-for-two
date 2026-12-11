import { downloadBasename, downloadBlob } from "~/lib/download";
import { request, requestForm, type SessionBoundRequestOptions } from "./core";

export const ROLE_CARD_MAX_BYTES = 22 * 1024 * 1024;
export type RoleCardAction = "create" | "overwrite" | "copy" | "skip";
export type RoleCardTargetState = "absent" | "active" | "archived" | "deleted";
export type RoleCardPreview = {
  card_id: string;
  name: string;
  source_work: string;
  interaction_mode: "remote" | "scene";
  initial_memory_count: number;
  portrait_present: boolean;
  portrait_preview: string | null;
  existing_role: { role_id: number; role_name: string } | null;
  can_overwrite: boolean;
  overwrite_reason: string | null;
  target_revision: string | null;
  target_state?: RoleCardTargetState;
  allowed_actions?: RoleCardAction[];
};
export type RoleCardImportResult = { role_id: number; card_id: string; action: RoleCardAction };

export const roleCardApi = {
  export(roleId: number, backendPath: string | undefined, scope: SessionBoundRequestOptions) {
    return request<Record<string, unknown>>(`/role/${roleId}/card`, { method: "GET", backendPath, ...scope });
  },
  preview(file: File, backendPath: string | undefined, scope: SessionBoundRequestOptions) {
    const form = new FormData();
    form.append("file", file);
    return requestForm<RoleCardPreview>("/role/cards/preview", form, { backendPath, ...scope });
  },
  import(file: File, action: RoleCardAction, revision: string | null, backendPath: string | undefined, scope: SessionBoundRequestOptions, operationId?: string) {
    const form = new FormData();
    form.append("file", file);
    form.append("action", action);
    if (revision) form.append("target_revision", revision);
    if (operationId) form.append("operation_id", operationId);
    return requestForm<RoleCardImportResult>("/role/cards/import", form, { backendPath, ...scope, replayAfterAuthRefresh: false });
  },
};

export function downloadRoleCard(card: Record<string, unknown>, name: string, isCurrent?: () => boolean) {
  const file = new Blob([JSON.stringify(card, null, 2)], { type: "application/json" });
  return downloadBlob(file, `${downloadBasename(name, "角色")}.t2-card.json`, isCurrent);
}
