import { publicBrand } from "~/branding/publicBrand";
import { getRuntimeConfig } from "~/lib/runtime-config";
import { normalizeBackendScope } from "~/lib/runtime-config-core";
import { isNativeGame } from "~/lib/native-game-runtime";

export const DEVICE_ID_STORAGE_KEY = "t2_device_id";
export const TRUSTED_CREDENTIAL_STORAGE_KEY = "t2_trusted_session";
const OLD_TRUSTED_CREDENTIAL_STORAGE_KEY = "t2_trusted_credential";

const TRUSTED_CREDENTIAL_BLOB_VERSION = 2;

type TrustedCredentialBlob = {
  version: 2;
  selector: string;
  backendScope: string;
};

const TRUST_SELECTOR = /^[A-Za-z0-9_-]{32}$/;
let nativeTrustedSession: { backendScope: string; version: string } | null = null;

const isClient = () =>
  typeof window !== "undefined" && typeof localStorage !== "undefined";

export type DeviceFingerprint = {
  userAgent: string;
  platform: string;
  architecture: string;
  timezone: string;
  language: string;
  languages: string[];
  screen: string;
};

export type DeviceContext = {
  device_id: string;
  device_fingerprint: DeviceFingerprint;
  device_label: string;
};

export function getStoredDeviceId(): string {
  if (!isClient()) return "";
  return localStorage.getItem(DEVICE_ID_STORAGE_KEY) || "";
}

export function getOrCreateDeviceId(): string {
  if (!isClient()) return "";
  const stored = getStoredDeviceId();
  if (stored) return stored;
  const next = createDeviceId();
  localStorage.setItem(DEVICE_ID_STORAGE_KEY, next);
  return next;
}

export function getTrustedCredential(
  backendPath = getRuntimeConfig().backendPath,
): string {
  if (!isClient()) return "";
  const expectedScope = normalizeBackendScope(backendPath);
  if (isNativeGame()) return nativeTrustedSession?.backendScope === expectedScope ? nativeTrustedSession.version : "";
  const raw = localStorage.getItem(TRUSTED_CREDENTIAL_STORAGE_KEY) || "";
  if (!raw) return "";
  let value: Partial<TrustedCredentialBlob>;
  try {
    value = JSON.parse(raw) as Partial<TrustedCredentialBlob>;
  } catch {
    return "";
  }
  const selector = value.selector;
  const storedScope = normalizeBackendScope(value.backendScope);
  if (
    value.version !== TRUSTED_CREDENTIAL_BLOB_VERSION
    || typeof selector !== "string" || !TRUST_SELECTOR.test(selector)
    || !storedScope
  ) {
    return "";
  }
  if (!expectedScope || storedScope !== expectedScope) return "";
  return selector;
}

export function setTrustedCredential(
  value: string | null | undefined,
  backendPath = getRuntimeConfig().backendPath,
): void {
  if (!isClient()) return;
  const credential = String(value || "").trim();
  const backendScope = normalizeBackendScope(backendPath);
  if (isNativeGame()) {
    nativeTrustedSession = TRUST_SELECTOR.test(credential) && backendScope ? { backendScope, version: credential } : null;
    return;
  }
  if (TRUST_SELECTOR.test(credential)) {
    if (!backendScope) {
      throw new Error("trusted credentials require a resolved backend scope");
    }
    const blob: TrustedCredentialBlob = {
      version: TRUSTED_CREDENTIAL_BLOB_VERSION,
      selector: credential,
      backendScope,
    };
    localStorage.setItem(TRUSTED_CREDENTIAL_STORAGE_KEY, JSON.stringify(blob));
  } else {
    localStorage.removeItem(TRUSTED_CREDENTIAL_STORAGE_KEY);
  }
}

export function clearTrustedCredential(): void {
  setTrustedCredential("");
}

/** Remove only malformed/origin-less data while the auth mutation lock is held. */
export function discardUnusableTrustedCredentialWithinMutationLock(): void {
  if (!isClient()) return;
  localStorage.removeItem(OLD_TRUSTED_CREDENTIAL_STORAGE_KEY);
  const raw = localStorage.getItem(TRUSTED_CREDENTIAL_STORAGE_KEY) || "";
  if (!raw) return;
  try {
    const value = JSON.parse(raw) as Partial<TrustedCredentialBlob>;
    const selector = value.selector;
    const backendScope = normalizeBackendScope(value.backendScope);
    if (
      value.version === TRUSTED_CREDENTIAL_BLOB_VERSION
      && typeof selector === "string" && TRUST_SELECTOR.test(selector)
      && backendScope
    ) {
      return;
    }
  } catch {
    // The cleanup below is intentionally performed only under the caller's
    // origin-wide auth mutation lock.
  }
  localStorage.removeItem(TRUSTED_CREDENTIAL_STORAGE_KEY);
}

export function getDeviceContext(): DeviceContext {
  const deviceId = getOrCreateDeviceId();
  const fingerprint = collectDeviceFingerprint();
  return {
    device_id: deviceId,
    device_fingerprint: fingerprint,
    device_label: formatDeviceLabel(fingerprint),
  };
}

function createDeviceId(): string {
  const cryptoApi = typeof globalThis !== "undefined" ? globalThis.crypto : undefined;
  if (cryptoApi?.randomUUID) {
    return cryptoApi.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (cryptoApi?.getRandomValues) {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function collectDeviceFingerprint(): DeviceFingerprint {
  if (!isClient()) {
    return {
      userAgent: "",
      platform: "",
      architecture: "",
      timezone: "Asia/Shanghai",
      language: "zh-CN",
      languages: [],
      screen: "",
    };
  }
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
  const languages = Array.from(navigator.languages || []);
  const uaDataArchitecture = (globalThis as any).navigator?.userAgentData?.architecture || "";
  const architecture = inferDeviceArchitecture(
    uaDataArchitecture,
    navigator.userAgent,
    navigator.platform,
  );
  const screenSize = typeof screen === "undefined"
    ? ""
    : `${screen.width}x${screen.height}@${window.devicePixelRatio || 1}`;
  return {
    userAgent: navigator.userAgent || "",
    platform: navigator.platform || "",
    architecture,
    timezone,
    language: navigator.language || "",
    languages,
    screen: screenSize,
  };
}

function inferDeviceArchitecture(
  userAgentDataArchitecture: string,
  userAgent: string,
  platform: string,
): string {
  const normalizedArchitecture = String(userAgentDataArchitecture || "").trim().toLowerCase();
  if (normalizedArchitecture && normalizedArchitecture !== "unknown") return normalizedArchitecture;
  const safeUserAgent = String(userAgent || "");
  const lowerUserAgent = safeUserAgent.toLowerCase();
  const lowerPlatform = String(platform || "").toLowerCase();
  if (/(arm64|aarch64|apple ?(silicon)?)/.test(lowerUserAgent) || /arm64/.test(lowerPlatform)) {
    return "arm64";
  }
  if (/\b(?:x86_64|x64|amd64|wow64)\b/i.test(safeUserAgent) || /\(intel\)/i.test(safeUserAgent)) {
    return "x86_64";
  }
  return "";
}

export function formatDeviceLabel(fingerprint: DeviceFingerprint): string {
  const agent = fingerprint.userAgent;
  const browser = agent.includes("GameDesktop/")
    ? `${publicBrand.desktop_product_name} Desktop`
    : agent.includes("Edg/")
    ? "Edge"
    : agent.includes("Chrome/") || agent.includes("Chrome on")
      ? "Chrome"
      : agent.includes("Safari/") && agent.includes("Version/")
        ? "Safari"
        : agent.includes("Firefox/")
          ? "Firefox"
          : "Browser";
  const platform = agent.includes("iPhone") || fingerprint.platform === "iPhone"
    ? "iPhone"
    : agent.includes("iPad") || fingerprint.platform === "iPad"
      ? "iPad"
      : agent.includes("Android")
        ? "Android"
        : agent.includes("Macintosh") || fingerprint.platform === "MacIntel"
          ? describeMacPlatform(fingerprint.architecture)
          : agent.includes("Windows")
            ? "Windows"
            : agent.includes("Linux")
              ? "Linux"
              : "当前设备";
  return `${platform} · ${browser}`.slice(0, 128);
}

function describeMacPlatform(architecture: string): string {
  const normalized = architecture.toLowerCase();
  if (normalized.includes("arm") || normalized.includes("aarch64") || normalized.includes("arm64")) {
    return "Mac (Apple Silicon)";
  }
  if (normalized.includes("x86") || normalized.includes("amd64") || normalized.includes("intel")) {
    return "Mac (Intel)";
  }
  return "Mac";
}

export function normalizeDisplayDeviceLabel(
  label: string | null | undefined,
  userAgent = "",
): string {
  const raw = String(label || "").trim();
  if (raw && !/\b(?:MacIntel|Win32|Linux\s+(?:x86_64|aarch64)|on\s+(?:Mac|Windows|Linux|Android|iPhone|iPad))\b/i.test(raw)) {
    return raw.slice(0, 128);
  }
  const combinedAgent = `${raw} ${userAgent}`.trim();
  return formatDeviceLabel({
    userAgent: combinedAgent,
    platform: /MacIntel/i.test(combinedAgent)
      ? "MacIntel"
      : /iPhone/i.test(combinedAgent)
        ? "iPhone"
      : /iPad/i.test(combinedAgent)
        ? "iPad"
        : "",
    architecture: inferDeviceArchitecture(
      "",
      combinedAgent,
      /MacIntel/i.test(combinedAgent)
        ? "MacIntel"
        : /iPhone/i.test(combinedAgent)
          ? "iPhone"
          : /iPad/i.test(combinedAgent)
            ? "iPad"
            : "",
    ),
    timezone: "",
    language: "",
    languages: [],
    screen: "",
  });
}
