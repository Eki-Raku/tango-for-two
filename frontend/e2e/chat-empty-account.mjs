// #114: real application routes with synthetic HTTP; no real account or model calls.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createChatRetryFixture } from "./chat-connection-retry.fixture.mjs";
import { pickOpenPort } from "./runtime-behavior-harness.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = process.env.T2_EMPTY_CHAT_EVIDENCE_DIR || `${root}/output/playwright/chat-empty-account/${Date.now()}`;
const port = await pickOpenPort();
const origin = `http://127.0.0.1:${port}`;
const backend = "https://isolated-chat.invalid";
await mkdir(output, { recursive: true });
const frontend = spawn("npm", ["run", "dev", "--", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
  cwd: root, env: { ...process.env, VITE_T2_BACKEND_URL: backend, VITE_T2_BROWSER_BACKEND_URL: backend },
  detached: true, stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
for (const stream of [frontend.stdout, frontend.stderr]) stream.on("data", chunk => { logs = (logs + chunk).slice(-3000); });
const result = { startedAt: new Date().toISOString(), mode: "actual local application / synthetic HTTP", checks: [], requests: [], screenshots: [], errors: [], externalRequests: 0, closed: false };
let browser;
/** @type {import("playwright").Page | undefined} */
let activePage;
async function poll(check, message) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(message);
}
async function screenshot(page, name) {
  const path = `${output}/${name}.png`;
  await page.screenshot({ path });
  result.screenshots.push(path);
}
async function createContext(viewport, empty) {
  const context = await browser.newContext({ viewport, reducedMotion: "reduce" });
  await context.addInitScript(({ backend }) => {
    // Synthetic local fixture session, never copied from an authenticated browser.
    localStorage.setItem("t2_auth_session_v2", JSON.stringify({ version: 2, backendScope: backend, tokenVersion: 1,
      accessToken: "fixture-only", sessionId: "fixture-only" }));
    localStorage.setItem("theme", "light");
  }, { backend });
  const fixture = createChatRetryFixture({ failProfile: false });
  await context.route("**/*", route => {
    const request = route.request();
    const url = request.url();
    const parsed = new URL(url);
    if (parsed.origin === origin && parsed.pathname === "/t2-config.json") {
      return route.fulfill({ json: { backendPath: backend } });
    }
    if (url.startsWith(`${backend}/api/`)) {
      const path = new URL(url).pathname;
      result.requests.push({ empty, method: request.method(), path,
        configRead: path === "/api/system/config" && request.method() === "POST" && request.postData() === "{}" });
      const json = data => route.fulfill({ contentType: "application/json", body: JSON.stringify({ code: 200, data }) });
      if (path === "/api/access/me") return json({
        permissions: ["chat.view", "chat.send", "roles.view", "workshop.view"],
        menus: [],
      });
      if (path === "/api/role/avatar/generate/status") return json([]);
      if (empty && path === "/api/system/config") return json({ role_id: 0, role_name: "未选择角色", companion_name: "你", theme: "light" });
      if (empty && ["/api/role/list", "/api/chat/unread-summary"].includes(path)) return json([]);
      return fixture.handle(route);
    }
    if (new URL(url).origin === origin || url.startsWith("data:") || url.startsWith("blob:")) return route.continue();
    result.externalRequests += 1;
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", error => result.errors.push(error.message));
  activePage = page;
  return { context, page };
}
async function assertEmpty(page) {
  await page.waitForURL(`${origin}/chat`);
  await page.getByText("还没有角色", { exact: true }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/chat");
  assert.equal(await page.getByRole("textbox", { name: "聊天输入" }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "发送", exact: true }).count(), 0);
  assert.equal(await page.locator("[data-message-id]").count(), 0);
  assert.equal(await page.getByRole("link", { name: "创建角色", exact: true }).getAttribute("href"), "/workshop");
}
try {
  await poll(async () => { try { return (await fetch(`${origin}/t2-config.json`)).ok; } catch { return false; } }, `frontend startup: ${logs}`);
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {}) });
  for (const [name, viewport] of [["desktop", { width: 1280, height: 900 }], ["mobile", { width: 390, height: 844 }]]) {
    const { context, page } = await createContext(viewport, true);
    await page.goto(`${origin}/chat`, { waitUntil: "domcontentloaded" });
    await assertEmpty(page);
    result.checks.push(`${name}: direct /chat stays with empty feedback without a composer`);
    await page.reload({ waitUntil: "domcontentloaded" });
    await assertEmpty(page);
    result.checks.push(`${name}: refresh stays on /chat`);
    await page.keyboard.press("Enter");
    await assertEmpty(page);
    await screenshot(page, `${name}-empty-chat`);
    await page.goto(`${origin}/roles`, { waitUntil: "domcontentloaded" });
    await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: /联络/ }).click();
    await assertEmpty(page);
    result.checks.push(`${name}: normal navigation returns to /chat without forced creation`);
    // /system/config is an existing read-only POST; every other non-read request is forbidden here.
    assert.deepEqual(result.requests.filter(request => request.empty && !["GET", "OPTIONS"].includes(request.method) && !request.configRead), []);
    result.checks.push(`${name}: idle, refresh and Enter cause no send/create/generate requests`);
    await page.getByRole("link", { name: "创建角色", exact: true }).click();
    await page.waitForURL("**/workshop");
    await page.getByRole("navigation", { name: "角色工坊进度" }).waitFor();
    assert.deepEqual(result.requests.filter(request => request.empty && !["GET", "OPTIONS"].includes(request.method) && !request.configRead), []);
    result.checks.push(`${name}: only explicit create link opens workshop, without generation POST`);
    await context.close();
  }
  const { context, page } = await createContext({ width: 1280, height: 900 }, false);
  await page.goto(`${origin}/chat`, { waitUntil: "domcontentloaded" });
  await page.locator("[data-chat-transcript]").waitFor();
  assert.equal(new URL(page.url()).pathname, "/chat");
  assert.equal(await page.locator("[data-message-id]").count(), 3);
  assert.equal(await page.getByLabel("聊天输入").isDisabled(), false);
  assert.equal(await page.getByText("还没有角色", { exact: true }).count(), 0);
  await screenshot(page, "selected-role-chat");
  result.checks.push("existing selected role: history and enabled composer remain available");
  await context.close();
  assert.equal(result.externalRequests, 0);
  assert.deepEqual(result.errors, []);
} catch (error) {
  result.failure = error.message;
  result.failedUrl = activePage?.url();
  if (activePage && !activePage.isClosed()) await screenshot(activePage, "failure");
  throw error;
} finally {
  await browser?.close();
  if (frontend.exitCode === null) {
    const stopped = once(frontend, "exit");
    process.kill(-frontend.pid, "SIGTERM");
    await stopped;
  }
  result.closed = true;
  result.finishedAt = new Date().toISOString();
  await writeFile(`${output}/result.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ output, checks: result.checks, failure: result.failure, closed: result.closed }, null, 2));
}
