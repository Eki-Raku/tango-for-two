// Refresh recovery stays inside this tab, backend, account and login session.
const storageKey = (scope: string) => `t2:chat-drafts:${scope}`;
const pending = new Map<string, { drafts: Record<string, string>; cancel: () => void }>();

export function readConversationDrafts(scope: string): Record<string, string> {
  if (!scope || typeof window === "undefined") return {};
  const current = pending.get(scope);
  if (current) return current.drafts;
  try {
    const value: unknown = JSON.parse(window.sessionStorage.getItem(storageKey(scope)) || "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([, draft]) => typeof draft === "string" && draft.length > 0));
  } catch { return {}; }
}

export function writeConversationDrafts(scope: string, drafts: Record<string, string>): void {
  if (!scope || typeof window === "undefined") return;
  pending.get(scope)?.cancel();
  pending.delete(scope);
  try {
    if (Object.keys(drafts).length) window.sessionStorage.setItem(storageKey(scope), JSON.stringify(drafts));
    else window.sessionStorage.removeItem(storageKey(scope));
  } catch { /* In-memory editing remains available if browser storage is blocked. */ }
}

export function scheduleConversationDraftWrite(scope: string, drafts: Record<string, string>): void {
  if (!scope || typeof window === "undefined") return;
  const host = window;
  pending.get(scope)?.cancel();
  const flush = () => writeConversationDrafts(scope, drafts);
  const timer = setTimeout(flush, 180);
  host.addEventListener("pagehide", flush, { once: true });
  pending.set(scope, { drafts, cancel: () => {
    clearTimeout(timer);
    host.removeEventListener("pagehide", flush);
  } });
}
