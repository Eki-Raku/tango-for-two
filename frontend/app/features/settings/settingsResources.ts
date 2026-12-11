/** 设置业务依赖：仅传递失效信号和合并在途读取，不缓存业务数据。 */
export type SettingsDomain = "packages" | "groups" | "members" | "roles" | "menus" | "features" | "accounts" | "offers" | "codes" | "redemptions" | "personal" | "catalog" | "gateway" | "search" | "usage";
export function settingsDomain(path: string): SettingsDomain | null {
  const p = path.split("?", 1)[0];
  if (p.startsWith("/my/package-offers")) return "offers";
  if (p.startsWith("/my/package-redemptions")) return "redemptions";
  if (p.startsWith("/my/models/search-api")) return "search";
  if (p.startsWith("/my/models")) return "personal";
  if (p.startsWith("/personal-usage")) return "usage";
  return null;
}
const dependencies: Record<SettingsDomain, readonly SettingsDomain[]> = {
  packages: ["packages"], groups: ["groups", "packages"], members: ["members", "groups", "packages", "accounts", "redemptions"],
  roles: ["roles"], menus: ["menus"], features: ["features", "menus", "roles"],
  accounts: ["accounts", "roles", "groups", "members", "redemptions"],
  offers: ["offers", "groups", "packages"], codes: ["codes", "offers", "groups", "redemptions"],
  redemptions: ["redemptions", "groups", "offers", "packages", "members"],
  personal: ["personal", "packages", "groups", "members", "redemptions", "gateway", "search"],
  catalog: ["catalog", "gateway"], gateway: ["gateway"], search: ["search"],
  usage: ["usage", "members", "groups", "packages", "redemptions", "personal"],
};
export const settingsDependencies = (path: string): readonly SettingsDomain[] => {
  // 账号选项同时依赖角色与组；包引用/组引用也随关联变更失效。
  const domain = settingsDomain(path); return domain ? dependencies[domain] : [];
};
type Listener = { scope: string; dependencies: readonly SettingsDomain[]; notify: () => void };
const listeners = new Set<Listener>();
const pending = new Map<string, { controller: AbortController; promise: Promise<unknown>; dependencies: readonly SettingsDomain[]; scope: string; users: number }>();
export function subscribeSettings(scope: string, dependencies: readonly SettingsDomain[], notify: () => void) {
  const listener = { scope, dependencies, notify }; listeners.add(listener); return () => { listeners.delete(listener); };
}
export function invalidateSettings(scope: string, domain: SettingsDomain) {
  for (const [key, read] of pending) if (read.scope === scope && read.dependencies.includes(domain)) { read.controller.abort(); pending.delete(key); }
  for (const listener of listeners) if (listener.scope === scope && listener.dependencies.includes(domain)) listener.notify();
}
export function readSettings<T>(scope: string, path: string, load: (signal: AbortSignal) => Promise<T>) {
  const key = JSON.stringify([scope, path]);
  let entry = pending.get(key);
  if (!entry) {
    const controller = new AbortController();
    const promise = load(controller.signal).then(value => { if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError"); return value; })
      .finally(() => { if (pending.get(key)?.promise === promise) pending.delete(key); });
    entry = { controller, promise, dependencies: settingsDependencies(path), scope, users: 0 };
    pending.set(key, entry);
  }
  entry.users++;
  let released = false;
  const owned = entry;
  return { promise: owned.promise as Promise<T>, release() {
    if (released) return; released = true;
    owned.users--;
    if (!owned.users && pending.get(key) === owned) { owned.controller.abort(); pending.delete(key); }
  } };
}
export function settingsWriteDomain(path: string): SettingsDomain | null {
  if (/\/(preview|test)$/.test(path)) return null;
  return settingsDomain(path);
}
export const SETTINGS_CHANGED = "t2:settings-resource-changed";
