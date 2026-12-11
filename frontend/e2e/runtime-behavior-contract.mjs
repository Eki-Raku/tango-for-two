// 浏览器运行时契约：双标签页刷新、SSE 范围隔离、阅读游标和失败消息恢复。
// harness（mock 后端 / preview 引导 / 等待原语）已拆至 runtime-behavior-harness.mjs。
import assert from "node:assert/strict";

import { chromium } from "playwright";
import { verifyRealtimeRecovery } from "./runtime-realtime-recovery.mjs";

import {
  CHAPTER_ID,
  EXPIRED_ACCESS_TOKEN,
  INITIAL_CHAT_READY_TIMEOUT_MS,
  INITIAL_REFRESH_TOKEN,
  LIVE_ACCESS_TOKEN,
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
} from "./runtime-behavior-harness.mjs";

function collectPageDiagnostics(page) {
  const consoleErrors = [];
  const pageErrors = [];
  const requestFailures = [];
  page.on("console", (message) => {
    if (message.type() === "error") appendBounded(consoleErrors, message.text());
  });
  page.on("pageerror", (error) => appendBounded(pageErrors, error.message));
  page.on("requestfailed", (request) => appendBounded(requestFailures, {
    method: request.method(),
    url: request.url(),
    error: request.failure()?.errorText || "unknown",
  }));
  return async () => ({
    url: page.url(),
    body: await page.locator("body").innerText({ timeout: 1_000 })
      .then((text) => text.slice(0, 2_000))
      .catch((error) => `<body unavailable: ${error.message}>`),
    consoleErrors,
    pageErrors,
    requestFailures,
  });
}

async function collectInitialBootstrapDiagnostics(backend, firstDiagnostics, secondDiagnostics) {
  const [first, second] = await Promise.all([firstDiagnostics(), secondDiagnostics()]);
  return {
    mock: {
      configFailures: backend.state.configFailures,
      configFailuresRemaining: backend.state.configFailuresRemaining,
      configRequests: backend.state.configRequests,
      staleProfileRequests: backend.state.staleProfileRequests,
      refreshCalls: backend.state.refreshCalls,
      requestLog: backend.state.requestLog,
    },
    first,
    second,
  };
}

async function throwInitialBootstrapDiagnostics(error, backend, firstDiagnostics, secondDiagnostics) {
  const detail = await collectInitialBootstrapDiagnostics(backend, firstDiagnostics, secondDiagnostics);
  const failure = error instanceof Error ? error : new Error(String(error));
  const diagnosticError = new Error(
    `${failure.message}\nRuntime bootstrap diagnostics: ${JSON.stringify(detail)}`,
    { cause: failure },
  );
  diagnosticError.name = failure.name;
  throw diagnosticError;
}

async function waitForInitialChatLogs(first, second, backend, firstDiagnostics, secondDiagnostics) {
  const logsReady = Promise.all([
    first.getByRole("region", { name: `与${ROLE_NAME}的对话` }).waitFor({ timeout: INITIAL_CHAT_READY_TIMEOUT_MS }),
    second.getByRole("region", { name: `与${ROLE_NAME}的对话` }).waitFor({ timeout: INITIAL_CHAT_READY_TIMEOUT_MS }),
  ]);
  let slowTimer;
  const slowBootstrap = new Promise((resolve) => {
    slowTimer = setTimeout(() => resolve(true), SLOW_BOOTSTRAP_DIAGNOSTIC_MS);
  });
  try {
    const exceededInitialBudget = await Promise.race([
      logsReady.then(() => false),
      slowBootstrap,
    ]);
    if (exceededInitialBudget) {
      const detail = await collectInitialBootstrapDiagnostics(backend, firstDiagnostics, secondDiagnostics);
      console.warn(`[runtime-e2e] initial chat bootstrap exceeded ${SLOW_BOOTSTRAP_DIAGNOSTIC_MS}ms: ${JSON.stringify(detail)}`);
    }
    await logsReady;
  } catch (error) {
    await throwInitialBootstrapDiagnostics(error, backend, firstDiagnostics, secondDiagnostics);
  } finally {
    clearTimeout(slowTimer);
  }
}

async function seedExpiredSession(context, origin, backendScope) {
  await context.addCookies([{ name: `t2-refresh-${SESSION_ID}`, value: INITIAL_REFRESH_TOKEN,
    url: backendScope, httpOnly: true, sameSite: "Lax" }]);
  const seed = await context.newPage();
  try {
    await seed.goto(`${origin}/login`, { waitUntil: "domcontentloaded" });
    await seed.evaluate(({ accessToken, sessionId, backendScope }) => {
      localStorage.clear();
      sessionStorage.clear();
      localStorage.setItem("t2_auth_session_v2", JSON.stringify({
        version: 2,
        backendScope,
        tokenVersion: 1,
        accessToken,
        sessionId,
      }));
    }, {
      accessToken: EXPIRED_ACCESS_TOKEN,
      sessionId: SESSION_ID,
      backendScope,
    });
  } finally {
    await seed.close();
  }
}

const backend = await startMockBackend();
let vite;

try {
  buildFrontendForPreview(backend.origin);
  const port = await pickOpenPort();
  const origin = `http://127.0.0.1:${port}`;
  vite = startPreview(port);
  await waitForPreviewBuild(origin, vite);
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await seedExpiredSession(context, origin, backend.origin);
    const first = await context.newPage();
    const second = await context.newPage();
    const firstDiagnostics = collectPageDiagnostics(first);
    const secondDiagnostics = collectPageDiagnostics(second);
    await Promise.all([
      first.goto(`${origin}/chat`, { waitUntil: "domcontentloaded" }),
      second.goto(`${origin}/chat`, { waitUntil: "domcontentloaded" }),
    ]);

    await waitForInitialChatLogs(first, second, backend, firstDiagnostics, secondDiagnostics);
    assert.deepEqual((await firstDiagnostics()).pageErrors, [], "initial chat must have no uncaught errors");
    assert.deepEqual((await secondDiagnostics()).pageErrors, [], "refreshed second tab must have no uncaught errors");
    assert.equal(backend.state.staleProfileRequests, 2, "both browser pages must exercise the expired access token");
    assert.ok(backend.state.refreshCalls >= 1, "the shared expired session must be refreshed");
    assert.equal(first.url().endsWith("/chat"), true);
    assert.equal(second.url().endsWith("/chat"), true);
    const storedAccessToken = await first.evaluate(() => JSON.parse(
      localStorage.getItem("t2_auth_session_v2") || "{}",
    ).accessToken);
    assert.equal(storedAccessToken, LIVE_ACCESS_TOKEN);

    const configRequestsBeforeRecovery = backend.state.configRequests;
    backend.state.configFailuresRemaining = 1;
    await first.reload({ waitUntil: "domcontentloaded" });
    await first.getByRole("region", { name: `与${ROLE_NAME}的对话` }).waitFor({ timeout: 15_000 });
    assert.equal(backend.state.configFailures, 1, "runtime config must recover from one transient 503");
    assert.ok(
      backend.state.configRequests >= configRequestsBeforeRecovery + 2,
      "runtime config must issue a retry after the transient 503",
    );

    await waitFor(
      () => first.getByRole("link", { name: /联络，\d+ 条未读消息/ }).count().then((count) => count > 0),
      "cross-role durable unread indicator",
    );
    assert.equal(await first.getByText("别的角色的消息只能形成未读").count(), 0);
    assert.equal(await first.getByText("别的世界线的消息不能串入当前对话").count(), 0);
    await waitFor(
      () => backend.state.readCursorCalls.filter((body) => (
        body.role_id === ROLE_ID
        && body.chapter_id === CHAPTER_ID
        && body.last_read_history_id === 100
      )).length >= 2,
      "per-tab read cursor synchronization",
    );
    assert.equal(
      backend.state.readCursorCalls.some((body) => (
        body.role_id === ROLE_ID && body.chapter_id !== CHAPTER_ID
      )),
      false,
      "an off-lineage SSE event must never advance the active conversation cursor",
    );

    const composer = first.getByRole("textbox", { name: "聊天输入" });
    const draft = "发送失败仍可在聊天中处理的消息";
    await composer.fill(draft);
    await first.getByRole("button", { name: "发送" }).click();
    const failedMessage = first.locator('[data-message-role="user"]').filter({ hasText: draft });
    await failedMessage.getByRole("button", { name: "处理发送失败的消息", exact: true }).waitFor();
    assert.equal(await composer.inputValue(), "", "failed text stays in its message row");
    assert.equal(backend.state.sendCalls, 1);

    // queued 只是入队；不推送失败 SSE，由正常页面轮询恢复持久失败。
    backend.state.replyMode = "accepted";
    await composer.fill("已入队但漏掉终态事件的消息");
    await first.getByRole("button", { name: "发送", exact: true }).click();
    const queuedMessage = first.locator('[data-message-role="user"]').filter({ hasText: "已入队但漏掉终态事件的消息" });
    await queuedMessage.waitFor();
    assert.equal(await first.getByRole("button", { name: "停止回复", exact: true }).count(), 0);
    assert.equal(backend.state.sendCalls, 2);
    assert.equal(await first.locator('[data-message-role="assistant"]').count(), 1);
    backend.state.replyFailure = true;
    await queuedMessage.getByRole("button", { name: "处理回复失败的消息", exact: true }).waitFor({ timeout: 30_000 });
    assert.equal(await first.getByRole("button", { name: "停止回复", exact: true }).count(), 0);
    await first.screenshot({ path: process.env.T2_RUNTIME_SCREENSHOT || "/tmp/t2-runtime-recovery.png" });

    assert.deepEqual((await firstDiagnostics()).pageErrors, [], "recovery flows must have no uncaught errors");

    console.log("浏览器已验证双标签页刷新、实时隔离、已读游标及失败消息恢复");
    await verifyRealtimeRecovery(browser);
  } finally {
    await browser.close();
  }
} finally {
  if (vite) await stopVite(vite);
  await backend.close();
}
