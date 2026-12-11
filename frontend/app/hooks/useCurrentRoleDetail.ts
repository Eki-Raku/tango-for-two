import { useEffect, useState } from "react";
import { roleApi, type RoleDetail } from "~/lib/api";
import { createAccountSessionKey, selectCurrentAuthSessionId } from "~/lib/account-scope";
import { normalizeBackendPath } from "~/lib/runtime-config-core";
import { writeCachedRoleImageUrl } from "~/lib/static-resource-cache";
import { useAuthStore } from "~/stores/authStore";
import { useUiRequestOwner } from "./useUiRequestOwner";

type RoleDetailOptions = { accountId: string; backendPath: string; remoteReady: boolean; roleId: number };
type DetailRequest = { promise: Promise<RoleDetail>; subscribers: number };
const pending = new Map<string, DetailRequest>();

/** 只共享当前仍有订阅者的读取；全部离开后 A→B→A 会开启新一轮。 */
export function acquireRoleDetailRequest(key: string, load: () => Promise<RoleDetail>) {
  let entry = pending.get(key);
  if (!entry) {
    // 顶栏可能先读完，延迟挂载的聊天页仍应复用本轮结果；最后订阅者离开才释放。
    const created: DetailRequest = { promise: Promise.resolve().then(load), subscribers: 0 };
    pending.set(key, created); entry = created;
  }
  entry.subscribers += 1;
  let released = false;
  return { promise: entry.promise, release: () => {
    if (released) return;
    released = true; entry.subscribers -= 1;
    if (entry.subscribers === 0 && pending.get(key) === entry) pending.delete(key);
  } };
}

/** 聊天顶标和消息共享只读详情，不写编辑页的 Role store。 */
export function useCurrentRoleDetail(options: RoleDetailOptions) {
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const backendPath = normalizeBackendPath(options.backendPath);
  const owner = useUiRequestOwner(options.roleId, backendPath, options.remoteReady);
  const scope = options.remoteReady && options.roleId > 0
    ? createAccountSessionKey({ backendPath, accountId: options.accountId, sessionId }) : "";
  const key = scope ? JSON.stringify([scope, options.roleId]) : "";
  const [snapshot, setSnapshot] = useState<{ key: string; owner: typeof owner; detail: RoleDetail } | null>(null);
  useEffect(() => {
    if (!key) return;
    const isCurrent = owner();
    const request = acquireRoleDetailRequest(key, () => roleApi.fetchDetail(options.roleId, backendPath));
    let live = true;
    void request.promise.then(detail => {
      if (!live || !isCurrent() || detail.role_id !== options.roleId) return;
      setSnapshot({ key, owner, detail });
      writeCachedRoleImageUrl({ backendPath, accountId: options.accountId, roleId: options.roleId }, detail.avatar_url || detail.portrait_url);
    }).catch(() => {});
    return () => { live = false; request.release(); };
  }, [key, owner, backendPath, options.accountId, options.roleId]);
  return snapshot?.key === key && snapshot.owner === owner ? snapshot.detail : null;
}
