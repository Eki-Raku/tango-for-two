declare const __T2_CLIENT_BUILD_COMMIT__: string;

const FULL_COMMIT = /^[0-9a-f]{40}$/;
export const loadedClientCommit = typeof __T2_CLIENT_BUILD_COMMIT__ === "string"
  && FULL_COMMIT.test(__T2_CLIENT_BUILD_COMMIT__) ? __T2_CLIENT_BUILD_COMMIT__ : "unknown";

export function readPublishedClientCommit(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const { component, commit } = payload as Record<string, unknown>;
  return component === "frontend" && typeof commit === "string" && FULL_COMMIT.test(commit) ? commit : null;
}

export function compareClientVersion(loaded: string, published: string | null): "same" | "different" | "unknown" {
  if (!FULL_COMMIT.test(loaded) || !published || !FULL_COMMIT.test(published)) return "unknown";
  return loaded === published ? "same" : "different";
}

/** A normal document link: keep the exact current path, search and fragment. */
export function currentDocumentUrl(href: string): string | null {
  try {
    const url = new URL(href);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function createClientVersionCheck({
  loaded, onPublished, fetcher = fetch, timeoutMs = 5000,
}: {
  loaded: string;
  onPublished: (commit: string) => void;
  fetcher?: typeof fetch;
  timeoutMs?: number;
}) {
  let active = true;
  let controller: AbortController | null = null;
  let pending: Promise<void> | null = null;
  function check(): Promise<void> {
    if (!active || !FULL_COMMIT.test(loaded)) return Promise.resolve();
    if (pending) return pending;
    const request = new AbortController();
    controller = request;
    const timer = setTimeout(() => request.abort(), timeoutMs);
    pending = (async () => {
      try {
        const response = await fetcher("/t2-build-version.json", {
          cache: "no-store", credentials: "omit", redirect: "error", signal: request.signal,
        });
        if (!response.ok) return;
        const commit = readPublishedClientCommit(await response.json());
        if (active && !request.signal.aborted && commit) onPublished(commit);
      } catch { /* An unavailable check neither dismisses a known update nor reloads the page. */ }
      finally {
        clearTimeout(timer);
        controller = null;
        pending = null;
      }
    })();
    return pending;
  }
  return {
    check,
    dispose() { active = false; controller?.abort(); },
  };
}
