import { runNpm } from "../../frontend/scripts/run-npm.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveFrontendBackendUrl } from "../../frontend/scripts/frontend-backend-config.mjs";
import { officialRoot } from "./official-root.mjs";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(scriptDirectory, "../../frontend");

function tauriBuildProfileFromEnvironment() {
  if (String(process.env.TAURI_ENV_DEBUG).toLowerCase() === "true") return "debug";
  if (String(process.env.TAURI_ENV_DEBUG).toLowerCase() === "false") return "release";
  const profile = String(process.env.TAURI_ENV_PROFILE || process.env.PROFILE || "").toLowerCase();
  if (profile === "debug" || profile === "development") return "debug";
  return "release";
}

function isLoopbackHost(hostname) {
  const host = String(hostname || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  return host === "localhost"
    || host.endsWith(".localhost")
    || /^127(?:\.|$)/.test(host)
    || host === "::1"
    || /^::(?:ffff:)?7f[0-9a-f]{2}:/.test(host);
}

export function validatePackagedBackendUrl(
  rawValue,
  { buildProfile = "release", allowLoopbackTest = false } = {},
) {
  const value = String(rawValue || "").trim();
  if (!value) {
    throw new Error("VITE_T2_BACKEND_URL is required in frontend/.env.local for a Tauri release build");
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("VITE_T2_BACKEND_URL must be an absolute HTTP(S) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("VITE_T2_BACKEND_URL must be an absolute HTTP(S) URL");
  }
  if (url.username || url.password) {
    throw new Error("VITE_T2_BACKEND_URL must not contain URL userinfo credentials");
  }
  const normalizedProfile = String(buildProfile || "release").toLowerCase();
  const isDebug = normalizedProfile === "debug" || normalizedProfile === "development";
  if (isLoopbackHost(url.hostname) && !(isDebug && allowLoopbackTest)) {
    throw new Error("VITE_T2_BACKEND_URL must not use localhost or a loopback address");
  }
  if (url.protocol === "http:" && !isDebug) {
    throw new Error("Tauri release builds require an HTTPS backend");
  }
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/+$/, "");
}

export function createPackagedRuntimeConfig(backendPath, buildProfile) {
  const normalizedProfile = String(buildProfile || "release").toLowerCase() === "debug"
    ? "debug"
    : "release";
  return {
    backendPath,
    buildProfile: normalizedProfile,
    transportPolicy: normalizedProfile === "release"
      ? "release-https-required"
      : "debug-http-explicit",
  };
}

export function buildTauriFrontend() {
  const buildProfile = tauriBuildProfileFromEnvironment();
  const allowLoopbackTest = buildProfile === "debug"
    && String(process.env.T2_ALLOW_LOOPBACK_TEST).toLowerCase() === "true";
  const backendPath = validatePackagedBackendUrl(
    buildProfile === "release" ? officialRoot() : resolveFrontendBackendUrl(), {
    buildProfile,
    allowLoopbackTest,
    },
  );
  const packagedRuntimeConfig = createPackagedRuntimeConfig(backendPath, buildProfile);
  console.info(
    `[build-tauri-frontend] profile=${packagedRuntimeConfig.buildProfile} transport-policy=${packagedRuntimeConfig.transportPolicy}`,
  );
  runNpm(["run", "build:game-app"], {
    cwd: frontendRoot,
    // Android's asset protocol may not make a root-level JSON file available
    // during the first WebView load. Keep the single validated config input in
    // Vite's bundle as the remote-only fallback.
    env: { ...process.env, VITE_T2_BACKEND_URL: backendPath },
    stdio: "inherit",
  });
  const outputDirectory = resolve(frontendRoot, "build-game-app/client");
  mkdirSync(outputDirectory, { recursive: true });
  writeFileSync(
    resolve(outputDirectory, "t2-config.json"),
    `${JSON.stringify(packagedRuntimeConfig, null, 2)}\n`,
    "utf8",
  );
}

const entryUrl = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (import.meta.url === entryUrl) {
  try {
    buildTauriFrontend();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
