import { runNpm } from "../scripts/run-npm.mjs";
// 浏览器运行时契约验收的支撑设施：mock 后端、Vite preview 引导与等待原语。
// 自 runtime-behavior-contract.mjs 连续切分；主脚本仅保留诊断收集与验收主流程。
import assert from "node:assert/strict";
import { handleReplyRecoveryMock } from "./runtime-reply-recovery-mock.mjs";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const FRONTEND_ROOT = fileURLToPath(new URL("..", import.meta.url));
const ACCOUNT_ID = "browser-runtime-account";
const ROLE_ID = 101;
const ROLE_NAME = "浏览器验收角色";
const CHAPTER_ID = 11;
const LINEAGE_ID = "lineage-current";
const EXPIRED_ACCESS_TOKEN = "browser-runtime-expired";
const LIVE_ACCESS_TOKEN = "browser-runtime-live";
const INITIAL_REFRESH_TOKEN = "browser-runtime-refresh";
const SESSION_ID = "browser-runtime-session";
const INITIAL_CHAT_READY_TIMEOUT_MS = 45_000;
const SLOW_BOOTSTRAP_DIAGNOSTIC_MS = 15_000;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, label, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await check()) return;
    } catch (error) {
      lastError = error;
    }
    await delay(60);
  }
  throw new Error(`${label} did not become true${lastError ? `: ${lastError.message}` : ""}`);
}

function responseHeaders() {
  return {
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, X-T2-Device-Id, X-T2-Reauth-Token, X-T2-Browser-Session",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Cache-Control": "no-store",
  };
}

function sendJson(res, status, data, message = status === 200 ? "ok" : "request failed") {
  res.writeHead(status, { ...responseHeaders(), "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({ code: status === 200 ? 200 : status, message, data }));
}

function sendUnauthorized(res) {
  sendJson(res, 401, null, "access token expired");
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function authHeader(req) {
  return String(req.headers.authorization || "");
}

function authState(req) {
  const header = authHeader(req);
  if (header === `Bearer ${EXPIRED_ACCESS_TOKEN}`) return "expired";
  if (header === `Bearer ${LIVE_ACCESS_TOKEN}`) return "live";
  return header ? "other" : "missing";
}

function appendBounded(items, value, limit = 20) {
  items.push(value);
  if (items.length > limit) items.splice(0, items.length - limit);
}

async function pickOpenPort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

function buildFrontendForPreview(backendOrigin) {
  runNpm(["run", "build:game-app"], {
    cwd: FRONTEND_ROOT,
    env: { ...process.env, VITE_T2_BACKEND_URL: backendOrigin },
    stdio: "pipe",
  });
  writeFileSync(
    fileURLToPath(new URL("../build-game-app/client/t2-config.json", import.meta.url)),
    `${JSON.stringify({ backendPath: backendOrigin }, null, 2)}\n`,
    "utf8",
  );
}

function startPreview(port, outputDirectory = "build-game-app/client") {
  let output = "";
  let startupError;
  // 从编译产物目录启动，以免项目的 Vite 插件把旧版对照测试指回当前版。
  const buildRoot = resolve(FRONTEND_ROOT, outputDirectory);
  const expectedIndex = readFileSync(resolve(buildRoot, "index.html"), "utf8");
  const child = spawn(process.execPath, [
    "./node_modules/vite/bin/vite.js",
    "preview", buildRoot,
    "--host", "127.0.0.1",
    "--port", String(port),
    "--strictPort",
    "--outDir", ".",
  ], {
    cwd: FRONTEND_ROOT,
    env: process.env,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const recordOutput = (chunk) => {
    output = `${output}${chunk}`.slice(-8_000);
  };
  child.stdout.on("data", recordOutput);
  child.stderr.on("data", recordOutput);
  child.once("error", (error) => {
    startupError = error;
  });
  return {
    child,
    expectedIndex,
    get output() {
      return output || "no process output";
    },
    get startupError() {
      return startupError;
    },
  };
}

async function stopVite(vite) {
  const { child } = vite;
  if (child.exitCode !== null) return;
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
    await Promise.race([gracefulExit, delay(5_000)]);
    if (child.exitCode === null) {
      const forcedExit = once(child, "exit");
      signal("SIGKILL");
      await forcedExit;
    }
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

async function startMockBackend() {
  const state = {
    configFailuresRemaining: 0,
    configFailures: 0,
    configRequests: 0,
    requestLog: [],
    staleProfileRequests: 0,
    staleProfileWaiters: [],
    refreshCalls: 0,
    streamConnections: 0,
    readCursorCalls: [],
    sendCalls: 0,
  };
  let staleProfileTimer;

  const releaseStaleProfileWaiters = () => {
    const waiters = state.staleProfileWaiters.splice(0);
    for (const response of waiters) {
      if (!response.writableEnded) sendUnauthorized(response);
    }
  };

  const server = createServer(async (req, res) => {
    if (/^http:\/\/127\.0\.0\.1:\d+$/.test(req.headers.origin || "")) {
      res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
    }
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const path = url.pathname;
    appendBounded(state.requestLog, { method: req.method, path, auth: authState(req) }, 80);
    if (req.method === "OPTIONS") {
      res.writeHead(204, responseHeaders());
      res.end();
      return;
    }

    if (path === "/api/auth/profile" && req.method === "GET") {
      if (authHeader(req) === `Bearer ${EXPIRED_ACCESS_TOKEN}`) {
        state.staleProfileRequests += 1;
        state.staleProfileWaiters.push(res);
        if (state.staleProfileWaiters.length >= 2) {
          clearTimeout(staleProfileTimer);
          releaseStaleProfileWaiters();
        } else {
          staleProfileTimer = setTimeout(releaseStaleProfileWaiters, 1_200);
        }
        return;
      }
      if (authHeader(req) !== `Bearer ${LIVE_ACCESS_TOKEN}`) {
        sendUnauthorized(res);
        return;
      }
      sendJson(res, 200, {
        user_id: ACCOUNT_ID,
        user_name: "浏览器验收用户",
        role: "user",
        permissions: ["app.chat"],
        account_status: "active",
        is_active: true,
        avatar_url: "",
        user_timezone: "Asia/Shanghai",
        display_timezone: "Asia/Shanghai",
      });
      return;
    }

    if (path === "/api/auth/refresh" && req.method === "POST") {
      const body = await readBody(req);
      const cookie = `t2-refresh-${SESSION_ID}=${INITIAL_REFRESH_TOKEN}`;
      if (req.headers["x-t2-browser-session"] !== "1" || body.session_id !== SESSION_ID
        || "refresh_token" in body || !req.headers.cookie?.split(/;\s*/).includes(cookie)) {
        sendUnauthorized(res);
        return;
      }
      state.refreshCalls += 1;
      // Both tabs may exchange the same cookie during the server's replay window.
      sendJson(res, 200, {
        access_token: LIVE_ACCESS_TOKEN,
        refresh_cookie: true,
        session_id: SESSION_ID,
      });
      return;
    }

    if (authHeader(req) !== `Bearer ${LIVE_ACCESS_TOKEN}`) {
      sendUnauthorized(res);
      return;
    }

    if (path === "/api/access/me" && req.method === "GET") {
      sendJson(res, 200, { permissions: ["chat.view", "chat.send"], menus: [] });
      return;
    }

    if (path === "/api/notifications/privacy" && req.method === "GET") {
      sendJson(res, 200, { push_preview_level: "off" });
      return;
    }

    if (path === "/api/system/config" && req.method === "POST") {
      state.configRequests += 1;
      if (state.configFailuresRemaining > 0) {
        state.configFailuresRemaining -= 1;
        state.configFailures += 1;
        sendJson(res, 503, null, "backend is restarting");
        return;
      }
      sendJson(res, 200, {
        role_id: ROLE_ID,
        role_name: ROLE_NAME,
        companion_name: "你",
        theme: "dark",
        theme_accent: "graphite",
        avatar_url: "",
        chat_background_url: "",
      });
      return;
    }

    if (path === "/api/chat/unread-summary" && req.method === "GET") {
      sendJson(res, 200, [
        {
          role_id: ROLE_ID,
          chapter_id: CHAPTER_ID,
          lineage_id: LINEAGE_ID,
          latest_visible_history_id: 100,
          last_read_history_id: 100,
          unread_count: 0,
        },
        {
          role_id: 202,
          chapter_id: 22,
          lineage_id: "lineage-other-role",
          latest_visible_history_id: 200,
          last_read_history_id: 199,
          unread_count: 1,
        },
      ]);
      return;
    }

    if (path === "/api/role/list" && req.method === "GET") {
      sendJson(res, 200, [
        { role_id: ROLE_ID, role_name: ROLE_NAME },
        { role_id: 202, role_name: "其他角色" },
      ]);
      return;
    }

    if (path === "/api/chat/chapters" && req.method === "GET") {
      const active = { id: CHAPTER_ID, role_id: ROLE_ID, title: "当前世界线",
        status: "active", is_active: true, is_read_only: false, message_count: 1 };
      sendJson(res, 200, { active, chapters: [active] });
      return;
    }

    if (path === "/api/events/stream" && req.method === "GET") {
      state.streamConnections += 1;
      res.writeHead(200, { ...responseHeaders(), "Content-Type": "text/event-stream; charset=utf-8" });
      const now = Date.now();
      const frames = [
        {
          schema_version: 2,
          event_type: "humanized_reply_part",
          event_id: "browser-runtime-other-role",
          occurred_at: now,
          account_id: ACCOUNT_ID,
          payload: {
            role_id: 202,
            chapter_id: 22,
            lineage_id: "lineage-other-role",
            history_id: 200,
            job_id: 902,
            part_index: 0,
            part_count: 1,
            content: "别的角色的消息只能形成未读",
          },
        },
        {
          schema_version: 2,
          event_type: "humanized_reply_part",
          event_id: "browser-runtime-other-lineage",
          occurred_at: now + 1,
          account_id: ACCOUNT_ID,
          payload: {
            role_id: ROLE_ID,
            chapter_id: 99,
            lineage_id: "lineage-other-branch",
            history_id: 201,
            job_id: 903,
            part_index: 0,
            part_count: 1,
            content: "别的世界线的消息不能串入当前对话",
          },
        },
      ];
      for (const frame of frames) {
        res.write(`id: ${frame.event_id}\nevent: ${frame.event_type}\ndata: ${JSON.stringify(frame)}\n\n`);
      }
      res.end();
      return;
    }

    if (await handleReplyRecoveryMock({ path, req, res, state, sendJson, readBody,
      roleId: ROLE_ID, chapterId: CHAPTER_ID, lineageId: LINEAGE_ID })) return;

    if (path === "/api/chat/history" && req.method === "POST") {
      sendJson(res, 200, [{
        id: 100,
        chapter_id: CHAPTER_ID,
        role: "assistant",
        message: "当前世界线的起始消息",
        timestamp: Date.now(),
      }]);
      return;
    }

    if (path === "/api/chat/read-cursor" && req.method === "POST") {
      const body = await readBody(req);
      state.readCursorCalls.push(body);
      sendJson(res, 200, {
        role_id: ROLE_ID,
        chapter_id: CHAPTER_ID,
        lineage_id: LINEAGE_ID,
        last_read_history_id: 100,
      });
      return;
    }

    if (path === "/api/chat/send" && req.method === "POST") {
      state.sendCalls += 1;
      sendJson(res, 500, null, "simulated send failure");
      return;
    }

    if (path === "/api/role/detail" && req.method === "POST") {
      sendJson(res, 200, {
        role_id: ROLE_ID,
        role_name: ROLE_NAME,
        role_name_en: "Browser QA",
        companion_name: "你",
        avatar_url: "",
        portrait_url: "",
        role_background: "浏览器验收角色",
        role_appearance: "测试外貌",
        speech_pattern: "简洁",
        world_setting: "验收环境",
        extra_rules: "",
        base_point: { valence: 0, arousal: 0.5, control: 0.5, trust: 0.5, distance: 0.5, boundary: 0.5 },
        event_deltas: [],
      });
      return;
    }

    if (path === "/api/voice/settings" && req.method === "GET") {
      sendJson(res, 200, {
        configured: false,
        available_languages: ["auto", "zh", "en"],
        input_language: "auto",
        local_fallback_enabled: true,
      });
      return;
    }

    if (path === `/api/role/${ROLE_ID}/voice` && req.method === "GET") {
      sendJson(res, 200, null);
      return;
    }

    if (path === `/api/character/${ROLE_ID}/bond` && req.method === "GET") {
      sendJson(res, 200, { valence: 0.4, trust: 0.6 });
      return;
    }

    if (path === "/api/relationship/policy" || path === "/api/memory/dashboard") {
      // These optional panels are deliberately unavailable in this focused
      // runtime contract; the chat shell must retain a usable fallback.
      sendJson(res, 503, null, "optional panel unavailable");
      return;
    }

    if (path === "/api/proactive/preferences" && req.method === "GET") {
      sendJson(res, 200, { push_preview_level: "off" });
      return;
    }

    if (path === "/api/proactive/status" && req.method === "GET") {
      sendJson(res, 200, { role_id: ROLE_ID, kind: "available", label: "现在有空" });
      return;
    }

    sendJson(res, 404, null, `unhandled mock route: ${req.method} ${path}`);
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    state,
    async close() {
      clearTimeout(staleProfileTimer);
      releaseStaleProfileWaiters();
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  };
}

async function waitForPreviewBuild(origin, vite) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (vite.startupError) {
      throw new Error(`Vite failed to start: ${vite.startupError.message}`);
    }
    if (vite.child.exitCode !== null) {
      throw new Error(`Vite exited before serving the build (code ${vite.child.exitCode}): ${vite.output}`);
    }
    try {
      const response = await fetch(`${origin}/index.html`);
      if (response.ok) {
        assert.ok(await response.text() === vite.expectedIndex, "实际预览页面与指定构建不一致");
        return;
      }
    } catch (error) {
      if (error instanceof assert.AssertionError) throw error;
      // Vite is still starting.
    }
    await delay(60);
  }
  throw new Error(`Vite did not serve the expected build: ${vite.output}`);
}

export {
  ACCOUNT_ID,
  CHAPTER_ID,
  EXPIRED_ACCESS_TOKEN,
  INITIAL_CHAT_READY_TIMEOUT_MS,
  INITIAL_REFRESH_TOKEN,
  LIVE_ACCESS_TOKEN,
  LINEAGE_ID,
  ROLE_ID,
  ROLE_NAME,
  SESSION_ID,
  SLOW_BOOTSTRAP_DIAGNOSTIC_MS,
  appendBounded,
  buildFrontendForPreview,
  pickOpenPort,
  startMockBackend,
  startPreview,
  stopVite,
  waitFor,
  waitForPreviewBuild,
};
