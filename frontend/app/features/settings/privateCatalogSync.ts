import type { PrivateCatalog } from "./PrivateModelPicker";
import type { SettingsApi } from "./useSettingsApi";

// call 的身份随账号会话变化。同一连接修订的在途同步可被刚打开的弹窗接续。
const requests = new WeakMap<SettingsApi["call"], Map<string, Promise<PrivateCatalog>>>();

export function activeCatalogSync(call: SettingsApi["call"], id: number, revision?: number) {
  return requests.get(call)?.get(`${id}:${revision}`);
}

export function syncPrivateCatalog(call: SettingsApi["call"], id: number, revision?: number) {
  let entries = requests.get(call);
  if (!entries) requests.set(call, entries = new Map());
  const key = `${id}:${revision}`;
  const pending = entries.get(key);
  if (pending) return pending;
  const result = call<PrivateCatalog>(`/my/models/connections/${id}/catalog/sync`, "POST")
    .finally(() => entries.delete(key));
  entries.set(key, result);
  return result;
}
