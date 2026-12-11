import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));

export const FRONTEND_BACKEND_ENV_KEY = "VITE_T2_BACKEND_URL";
export const FRONTEND_BACKEND_CONFIG_FILE = ".env.local";
export const defaultFrontendRoot = resolve(scriptDirectory, "..");
const TEMPORARY_TUNNEL_HOST_SUFFIXES = [".trycloudflare.com"];

function parseEnvValue(raw) {
  const value = String(raw || "").trim();
  if (
    (value.startsWith('"') && value.endsWith('"'))
    || (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

export function readConfigValue(file, key) {
  if (!existsSync(file)) return "";
  let found = "";
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator <= 0 || trimmed.slice(0, separator).trim() !== key) continue;
    found = parseEnvValue(trimmed.slice(separator + 1));
  }
  return found;
}

function rejectTemporaryTunnel(value) {
  const backendUrl = String(value || "").trim();
  if (!backendUrl) return backendUrl;
  let hostname = "";
  try {
    hostname = new URL(backendUrl).hostname.toLowerCase();
  } catch {
    return backendUrl;
  }
  if (TEMPORARY_TUNNEL_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    throw new Error(
      `${FRONTEND_BACKEND_ENV_KEY} cannot use a temporary tunnel; configure a durable backend endpoint`,
    );
  }
  return backendUrl;
}

export function resolveFrontendBackendUrl({
  env = process.env,
  frontendRoot = defaultFrontendRoot,
} = {}) {
  const buildOverride = String(
    env[FRONTEND_BACKEND_ENV_KEY] || "",
  ).trim();
  if (buildOverride) return rejectTemporaryTunnel(buildOverride);
  return rejectTemporaryTunnel(
    readConfigValue(resolve(frontendRoot, FRONTEND_BACKEND_CONFIG_FILE), FRONTEND_BACKEND_ENV_KEY),
  );
}
