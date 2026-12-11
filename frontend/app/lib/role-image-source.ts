import type { RoleDetail } from "./api";
import { readCachedRoleImageUrl } from "./static-resource-cache";

type RoleImageScope = { backendPath: string; accountId: string; roleId: number };

/** 聊天头像与顶标沿同一来源顺序；其他角色详情不能成为当前角色的图片。 */
export function selectRoleImageSource(scope: RoleImageScope, detail: RoleDetail | null): string {
  const current = detail?.role_id === scope.roleId ? detail : null;
  return current?.avatar_url?.trim() || current?.portrait_url?.trim() || readCachedRoleImageUrl(scope);
}
