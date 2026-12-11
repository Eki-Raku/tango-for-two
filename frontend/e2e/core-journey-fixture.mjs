import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseBackendScopedAuthTokenBlob } from "../app/lib/auth-token-blob-core.mjs";
import { pickOpenPort } from "./runtime-behavior-harness.mjs";

export const FRONTEND_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const BACKEND_URL = requiredUrl("T2_CORE_BACKEND_URL");
export const RUN_ID = normalizedRunId(process.env.T2_CORE_RUN_ID);
export const ARTIFACT_DIR = resolve(
  process.env.T2_CORE_ARTIFACT_DIR
    || join(FRONTEND_ROOT, "test-results", "core-journey"),
);
export const TEST_OTP = "123456";
const DETERMINISTIC_MODEL = "game-core-deterministic-model";

const SESSION_STORAGE_KEY = "t2_auth_session_v2";
const DEVICE_STORAGE_KEY = "t2_device_id";

function normalizeFixtureBackendScope(raw) {
  const value = String(raw || "").trim().replace(/\/+$/, "");
  if (!value) return "";
  try {
    const url = new URL(value);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:")
      || url.username
      || url.password
    ) {
      return "";
    }
    const hostname = url.hostname.toLowerCase();
    if (hostname === "trycloudflare.com" || hostname.endsWith(".trycloudflare.com")) {
      return "";
    }
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function requiredUrl(name) {
  const value = String(process.env[name] || "").trim().replace(/\/$/, "");
  if (!/^https?:\/\/[^/]+/.test(value)) {
    throw new Error(`${name} must be an absolute HTTP(S) origin`);
  }
  return value;
}

function normalizedRunId(value) {
  const normalized = String(value || Date.now().toString(36))
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "")
    .slice(0, 24);
  return normalized || Date.now().toString(36);
}

export function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function pollUntil(
  operation,
  predicate,
  {
    label = "condition",
    timeoutMs = 60_000,
    intervalMs = 150,
  } = {},
) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  let lastValue;
  while (Date.now() < deadline) {
    try {
      lastValue = await operation();
    } catch (error) {
      lastError = error;
      await delay(intervalMs);
      continue;
    }
    if (await predicate(lastValue)) return lastValue;
    await delay(intervalMs);
  }
  const suffix = lastError ? ` (${lastError.message})` : "";
  throw new Error(`${label} did not become ready in ${timeoutMs}ms${suffix}`);
}

export async function ensureArtifactDirectory() {
  await mkdir(ARTIFACT_DIR, { recursive: true, mode: 0o700 });
  await chmod(ARTIFACT_DIR, 0o700);
  return ARTIFACT_DIR;
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export async function writeSanitizedArtifacts({
  steps,
  result,
  failure,
  artifactPrefix = "core-journey",
  suiteName = "game-core-journey",
  testcaseName = "desktop-and-mobile",
}) {
  await ensureArtifactDirectory();
  const normalizedPrefix = String(artifactPrefix || "")
    .trim()
    .toLowerCase();
  assert.match(
    normalizedPrefix,
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "artifactPrefix must be a safe kebab-case name",
  );
  const sanitizedSteps = steps.map((step) => ({
    name: step.name,
    status: step.status,
    duration_ms: step.duration_ms,
  }));
  await writeFile(
    join(ARTIFACT_DIR, `${normalizedPrefix}-steps.json`),
    `${JSON.stringify({ run_id: RUN_ID, steps: sanitizedSteps }, null, 2)}\n`,
    "utf8",
  );
  await chmod(join(ARTIFACT_DIR, `${normalizedPrefix}-steps.json`), 0o600);
  await writeFile(
    join(ARTIFACT_DIR, `${normalizedPrefix}-trace.json`),
    `${JSON.stringify({
      schema_version: 1,
      run_id: RUN_ID,
      spans: sanitizedSteps,
    }, null, 2)}\n`,
    "utf8",
  );
  await chmod(join(ARTIFACT_DIR, `${normalizedPrefix}-trace.json`), 0o600);
  if (result) {
    await writeFile(
      join(ARTIFACT_DIR, `${normalizedPrefix}-result.json`),
      `${JSON.stringify(result, null, 2)}\n`,
      "utf8",
    );
    await chmod(join(ARTIFACT_DIR, `${normalizedPrefix}-result.json`), 0o600);
  }
  const failures = failure ? 1 : 0;
  const failureXml = failure
    ? `<failure message="${escapeXml("Core Journey failed; inspect sanitized step status")}"/>`
    : "";
  await writeFile(
    join(ARTIFACT_DIR, `${normalizedPrefix}-junit.xml`),
    `<?xml version="1.0" encoding="UTF-8"?>\n`
      + `<testsuite name="${escapeXml(suiteName)}" tests="1" failures="${failures}">`
      + `<testcase classname="${escapeXml(normalizedPrefix)}" name="${escapeXml(testcaseName)}">${failureXml}</testcase>`
      + "</testsuite>\n",
    "utf8",
  );
  await chmod(join(ARTIFACT_DIR, `${normalizedPrefix}-junit.xml`), 0o600);
}

export function createStepRecorder() {
  const steps = [];
  return {
    steps,
    async run(name, operation) {
      const startedAt = Date.now();
      try {
        const result = await operation();
        steps.push({
          name,
          status: "passed",
          duration_ms: Date.now() - startedAt,
        });
        return result;
      } catch (error) {
        const failedStep = {
          name,
          status: "failed",
          duration_ms: Date.now() - startedAt,
        };
        if (/^[A-Z0-9_]{3,80}$/.test(String(error?.coreJourneyCode || ""))) {
          failedStep.reason_code = error.coreJourneyCode;
        }
        steps.push(failedStep);
        throw error;
      }
    },
  };
}

function boundedOutput(previous, chunk) {
  return `${previous}${chunk}`.slice(-12_000);
}

async function waitForFrontend(origin, serverState) {
  const config = await pollUntil(
    async () => {
      if (serverState?.child.exitCode !== null) {
        throw new Error(
          `frontend exited with ${serverState.child.exitCode}: ${serverState.output || "no output"}`,
        );
      }
      const response = await fetch(`${origin}/t2-config.json`, {
        cache: "no-store",
      });
      if (!response.ok) throw new Error(`runtime config returned ${response.status}`);
      return response.json();
    },
    (value) => Boolean(value?.backendPath),
    { label: "frontend runtime config", timeoutMs: 45_000, intervalMs: 200 },
  );
  assert.equal(
    String(config.backendPath).replace(/\/$/, ""),
    BACKEND_URL,
    "frontend must point at the real Core Journey backend",
  );
}

/** @param {{ onSpawn?: (runtime: { origin: string, child: import("node:child_process").ChildProcess, state: { output: string, child: import("node:child_process").ChildProcess | null } }) => void }} [options] */
export async function startFrontend({ onSpawn = () => {} } = {}) {
  const external = String(process.env.T2_CORE_FRONTEND_URL || "")
    .trim()
    .replace(/\/$/, "");
  if (external) {
    await waitForFrontend(external, null);
    return { origin: external, child: null };
  }

  const port = process.env.T2_CORE_FRONTEND_PORT ? Number(process.env.T2_CORE_FRONTEND_PORT) : await pickOpenPort();
  const origin = `http://127.0.0.1:${port}`;
  const state = { output: "", child: null };
  /** @type {NodeJS.ProcessEnv} */
  const childEnvironment = {};
  for (const key of [
    "PATH",
    "HOME",
    "TMPDIR",
    "CI",
    "NO_COLOR",
    "FORCE_COLOR",
    "PLAYWRIGHT_BROWSERS_PATH",
    "NODE_OPTIONS",
  ]) {
    if (process.env[key] !== undefined) {
      childEnvironment[key] = process.env[key];
    }
  }
  childEnvironment.VITE_T2_BACKEND_URL = BACKEND_URL;
  // vite 优先读浏览器后端地址，并会回退到本机 .env.local；测试须显式覆盖，不受开发者本地配置影响。
  childEnvironment.VITE_T2_BROWSER_BACKEND_URL = BACKEND_URL;
  const child = spawn(
    process.execPath,
    [
      "./node_modules/@react-router/dev/bin.cjs",
      "dev",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--strictPort",
    ],
    {
      cwd: FRONTEND_ROOT,
      env: childEnvironment,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  state.child = child;
  onSpawn({ origin, child, state });
  child.stdout.on("data", (chunk) => {
    state.output = boundedOutput(state.output, chunk);
  });
  child.stderr.on("data", (chunk) => {
    state.output = boundedOutput(state.output, chunk);
  });
  try {
    await waitForFrontend(origin, state);
    return { origin, child, state };
  } catch (error) {
    await stopFrontend({ child });
    throw error;
  }
}

export async function stopFrontend(runtime) {
  const child = runtime?.child;
  if (!child || child.exitCode !== null) return;
  const signal = (name) => {
    if (process.platform === "win32" || !child.pid) {
      child.kill(name);
    } else {
      process.kill(-child.pid, name);
    }
  };
  try {
    const gracefulExit = once(child, "exit");
    signal("SIGTERM");
    const stopped = await Promise.race([
      gracefulExit.then(() => true),
      delay(5_000).then(() => false),
    ]);
    if (!stopped && child.exitCode === null) {
      const forcedExit = once(child, "exit");
      signal("SIGKILL");
      await forcedExit;
    }
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

export async function installCoreObservers(context) {
  await context.addInitScript(() => {
    window.__gameCoreSseStates = [];
    window.addEventListener("t2-sse-connection-state", (event) => {
      const detail = event instanceof CustomEvent ? event.detail || {} : {};
      window.__gameCoreSseStates.push({
        connected: Boolean(detail.connected),
        reconnecting: Boolean(detail.reconnecting),
      });
      if (window.__gameCoreSseStates.length > 20) {
        window.__gameCoreSseStates.splice(
          0,
          window.__gameCoreSseStates.length - 20,
        );
      }
    });
  });
}

export function locateRoleCardControls(page, roleName) {
  const frontTrigger = page
    .getByRole("button", {
      name: `查看${roleName}的角色操作`,
      exact: true,
    })
    .and(page.locator("[data-role-card-front-trigger]"));
  const actions = page.getByRole("group", {
    name: `${roleName}的角色操作`,
    exact: true,
  });
  return { frontTrigger, actions };
}

/** @param {import("playwright").Page} page
 * @param {string} path
 * @param {{ method?: string, body?: unknown }} [options]
 */
export async function gameApi(page, path, {
  method = "GET",
  body,
} = {}) {
  const rawSession = await page.evaluate(
    (sessionStorageKey) => localStorage.getItem(sessionStorageKey),
    SESSION_STORAGE_KEY,
  );
  const session = parseBackendScopedAuthTokenBlob(
    rawSession,
    BACKEND_URL,
    normalizeFixtureBackendScope,
  );
  const response = await page.evaluate(
    async ({
      backendUrl,
      apiPath,
      requestMethod,
      requestBody,
      accessToken,
      deviceStorageKey,
    }) => {
      const headers = { Accept: "application/json" };
      if (requestBody !== undefined) headers["Content-Type"] = "application/json";
      if (accessToken) {
        headers.Authorization = `Bearer ${accessToken}`;
      }
      const deviceId = localStorage.getItem(deviceStorageKey);
      if (deviceId) headers["X-T2-Device-Id"] = deviceId;
      const result = await fetch(`${backendUrl}/api${apiPath}`, {
        method: requestMethod,
        headers,
        cache: "no-store",
        body: requestBody === undefined
          ? undefined
          : JSON.stringify(requestBody),
      });
      let envelope = null;
      try {
        envelope = await result.json();
      } catch {
        envelope = null;
      }
      return {
        ok: result.ok,
        status: result.status,
        code: envelope?.code,
        data: envelope?.data,
      };
    },
    {
      backendUrl: BACKEND_URL,
      apiPath: path,
      requestMethod: method,
      requestBody: body,
      accessToken: session?.accessToken || "",
      deviceStorageKey: DEVICE_STORAGE_KEY,
    },
  );
  if (!response.ok || response.code !== 200) {
    throw new Error(
      `Game API ${method} ${path} failed (${response.status}/${response.code ?? "no-code"})`,
    );
  }
  return response.data;
}

export async function waitForProvisionedAccount(page) {
  return pollUntil(
    () => gameApi(page, "/system/settings"),
    (settings) => settings?.common_provider === "newapi"
      && settings?.chat_model === DETERMINISTIC_MODEL
      && settings?.vector_dimension === 8,
    {
      label: "account vector settings and explicit New API chat route",
      timeoutMs: 30_000,
      intervalMs: 120,
    },
  );
}

const nextCodeAt = new Map();

export async function registerAccount(page, {
  origin,
  email,
  nickname,
  beforeSubmit,
}) {
  // 登录与注册已合一：新邮箱发码时自动转为注册，昵称输入随验证码步骤出现。
  await page.goto(`${origin}/register`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "登录或注册", exact: true }).waitFor();
  if (beforeSubmit) await beforeSubmit(page);
  await page.getByPlaceholder("you@example.com").fill(email);
  const issuedCode = page.waitForResponse((response) => (
    new URL(response.url()).pathname === "/api/auth/code/send" && response.ok()
  ));
  await page.getByRole("button", { name: "发送验证码" }).click();
  const issued = await (await issuedCode).json();
  nextCodeAt.set(email, Date.now() + issued.data.cooldown_seconds * 1000);
  await page.getByPlaceholder("可不填", { exact: true }).fill(nickname);
  await page.getByLabel("验证码输入").fill(TEST_OTP);
  await page.getByRole("button", { name: "确认注册", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/chat", {
    timeout: 20_000,
  });
  // 新账号引导会主动导航到账号页；通过界面结束后再开始独立的核心旅程。
  const dismissed = page.waitForResponse((response) => (
    new URL(response.url()).pathname === "/api/auth/onboarding"
    && response.request().method() === "PATCH" && response.ok()
  ));
  await page.getByRole("button", { name: "结束引导", exact: true }).click();
  await dismissed;
  await page.getByRole("button", { name: "结束引导", exact: true }).waitFor({ state: "hidden" });
  return gameApi(page, "/auth/profile");
}

export async function loginAccount(page, {
  origin,
  email,
  beforeSubmit,
}) {
  await pollUntil(() => Date.now(), (now) => now >= (nextCodeAt.get(email) || 0), {
    label: "verification code resend cooldown", timeoutMs: 65_000, intervalMs: 500,
  });
  await page.goto(`${origin}/login`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "登录或注册", exact: true }).waitFor();
  if (beforeSubmit) await beforeSubmit(page);
  await page.getByPlaceholder("you@example.com").fill(email);
  await page.getByRole("button", { name: "发送验证码" }).click();
  await page.getByLabel("验证码输入").fill(TEST_OTP);
  await page.waitForURL((url) => url.pathname === "/chat", {
    timeout: 20_000,
  });
  return gameApi(page, "/auth/profile");
}

export function localDate(offsetDays = 0) {
  const referenceDate = String(process.env.T2_CORE_REFERENCE_DATE || "").trim();
  const matchedReference = /^(\d{4})-(\d{2})-(\d{2})$/.exec(referenceDate);
  const value = matchedReference
    ? new Date(Date.UTC(
        Number(matchedReference[1]),
        Number(matchedReference[2]) - 1,
        Number(matchedReference[3]) + offsetDays,
      ))
    : new Date(Date.now() + offsetDays * 86_400_000);
  if (matchedReference) return value.toISOString().slice(0, 10);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(value);
}
