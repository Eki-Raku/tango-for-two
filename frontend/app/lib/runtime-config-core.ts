export const DEFAULT_REMOTE_BACKEND_PATH = "";

export type BackendLocation = {
  protocol: string;
  hostname: string;
};

export type BackendResolutionInput = {
  isDesktop: boolean;
  allowDesktopLoopback?: boolean;
  storedBackendPath?: string | null;
  runtimeConfigBackendPath?: string | null;
  location?: BackendLocation | null;
};

const EXPLICIT_PROTOCOL_RE = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//;
const TEMPORARY_TUNNEL_HOST_SUFFIXES = [".trycloudflare.com"] as const;

function looksLikeBareBackendHost(value: string): boolean {
  if (!value || EXPLICIT_PROTOCOL_RE.test(value) || /\s/.test(value)) {
    return false;
  }
  try {
    const url = new URL(`http://${value}`);
    const hostname = url.hostname.toLowerCase();
    return Boolean(
      hostname === "localhost" ||
      hostname.includes(".") ||
      hostname.includes(":")
    );
  } catch {
    return false;
  }
}

export function normalizeBackendPath(raw: string | null | undefined): string {
  const value = String(raw || "").trim().replace(/\/+$/, "");
  if (!value) return "";
  const candidate = looksLikeBareBackendHost(value) ? `http://${value}` : value;

  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return "";
    }
    if (url.username || url.password) {
      return "";
    }
    const hostname = url.hostname.toLowerCase();
    if (
      TEMPORARY_TUNNEL_HOST_SUFFIXES.some(
        (suffix) => hostname === suffix.slice(1) || hostname.endsWith(suffix),
      )
    ) {
      return "";
    }
    // The backend path is an API base, not a navigation URL. Query/fragment
    // state must never become part of credential ownership or fetch targets.
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/+$/, "");
  } catch {
    return "";
  }
}

export function normalizeBackendScope(raw: string | null | undefined): string {
  return normalizeBackendPath(raw);
}

export function isLocalDevelopmentLocation(location?: BackendLocation | null): boolean {
  const protocol = String(location?.protocol || "").toLowerCase();
  const hostname = String(location?.hostname || "").trim().toLowerCase();
  return (protocol === "http:" || protocol === "https:")
    && (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1");
}

function isLoopbackBackendPath(value: string): boolean {
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  } catch {
    return false;
  }
}

export function resolveBackendPath(input: BackendResolutionInput): string {
  const runtimePath = normalizeBackendPath(input.runtimeConfigBackendPath);
  if (runtimePath) {
    if (
      isLoopbackBackendPath(runtimePath)
      && !isLocalDevelopmentLocation(input.location)
      && !(input.isDesktop && input.allowDesktopLoopback)
    ) {
      return "";
    }
    return runtimePath;
  }

  return DEFAULT_REMOTE_BACKEND_PATH;
}
