/** 网页推送的纯函数部分，不依赖浏览器 API，便于单测。 */
export const PUSH_ROLE_QUERY = "push_role";

/** VAPID 公钥为 base64url，PushManager 需要原始字节。 */
export function urlBase64ToUint8Array(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const raw = atob(padded);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

/** 从通知点击带回的地址里取角色编号；非法值一律忽略。 */
export function parsePushRole(search: string): number {
  const raw = new URLSearchParams(search).get(PUSH_ROLE_QUERY) || "";
  if (!/^[1-9]\d*$/.test(raw)) return 0;
  const roleId = Number(raw);
  return Number.isSafeInteger(roleId) ? roleId : 0;
}

/** 去掉通知参数后的地址，用于切换角色后替换历史记录。 */
export function stripPushRole(pathname: string, search: string): string {
  const params = new URLSearchParams(search);
  params.delete(PUSH_ROLE_QUERY);
  const rest = params.toString();
  return rest ? `${pathname}?${rest}` : pathname;
}

export function sameKey(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
