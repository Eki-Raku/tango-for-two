export const ROLE_NAME_MAX = 50;
export const ROLE_NAME_TOO_LONG = `角色名最多 ${ROLE_NAME_MAX} 个字符`;

export function isRoleNameTooLong(name: string) {
  return Array.from(name.trim()).length > ROLE_NAME_MAX;
}
