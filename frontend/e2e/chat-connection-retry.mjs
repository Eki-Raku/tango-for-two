// T2-CLOUD-CHAT-CONNECTION-0520：聊天页瞬时读取失败后，正常 UI 单击「重试」一次恢复正确角色与历史，且不重复消息。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { accountId, createChatRetryFixture, roleName } from "./chat-connection-retry.fixture.mjs";
import { pickOpenPort, waitFor } from "./runtime-behavior-harness.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = process.env.T2_CHAT_RETRY_EVIDENCE_DIR || `${root}/output/playwright/chat-connection-retry`;
const port = await pickOpenPort();
const origin = `http://127.0.0.1:${port}`, backend = "http://127.0.0.1:55445";
// 这些控制台条目正是本次要复现的连接失败本身，作为证据记录，不计入意外错误。
const EXPECTED_CONSOLE = [/\[t2-api\] backend fetch failed/, /ERR_CONNECTION_REFUSED/, /Outdated Optimize Dep/, /status of 504/, /status of 404/];
await mkdir(output, { recursive: true });
const frontend = spawn("npm", ["run", "dev", "--", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
  cwd: root, env: { ...process.env, VITE_T2_BACKEND_URL: backend, VITE_T2_BROWSER_BACKEND_URL: origin }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
for (const stream of [frontend.stdout, frontend.stderr]) stream.on("data", chunk => { logs = (logs + chunk).slice(-3000); });
const result = { mode: "normal local /chat page; isolated synthetic HTTP fixture", account: accountId, role: roleName,
  checks: [], screenshots: [], expectedConsole: [], errors: [], externalRequests: 0, closed: false };
let browser, page;
try {
  await waitFor(async () => (await fetch(`${origin}/t2-config.json`)).ok, `frontend startup: ${logs}`);
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {}) });
  const context = await browser.newContext({ viewport: { width: 1180, height: 757 }, reducedMotion: "reduce" });
  await context.addInitScript(({ backend }) => {
    localStorage.setItem("t2_auth_session_v2", JSON.stringify({ version: 2, backendScope: backend, tokenVersion: 1,
      accessToken: "isolated-fixture-access", sessionId: "isolated-fixture-session" }));
    localStorage.setItem("theme", "light");
  }, { backend: origin });
  const fixture = createChatRetryFixture();
  await context.route("**/*", route => {
    const url = route.request().url();
    if (url.startsWith(`${origin}/api/`)) return fixture.handle(route);
    if (url.startsWith(origin) || url.startsWith("data:") || url.startsWith("blob:")) return route.continue();
    result.externalRequests += 1; return route.abort();
  });
  page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", error => result.errors.push(error.message));
  page.on("console", message => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (EXPECTED_CONSOLE.some(pattern => pattern.test(text))) result.expectedConsole.push(text);
    else result.errors.push(text);
  });

  // The title screen and the chat page are separate routes.
  await page.goto(`${origin}/chat`, { waitUntil: "domcontentloaded" });

  // 1) 瞬时读取失败：只给一个重试入口，不显示转写区。
  await page.getByText("无法连接后端服务，请检查连接地址或稍后重试", { exact: true }).waitFor();
  const retry = page.getByRole("button", { name: "重试", exact: true });
  assert.equal(await retry.count(), 1);
  assert.equal(await page.locator(".chat-transcript").count(), 0);
  const failedCalls = fixture.state.profileCalls;
  assert.ok(failedCalls >= 1, "profile must be read before the retry screen appears");
  result.screenshots.push(`${output}/connection-error.png`);
  await page.screenshot({ path: `${output}/connection-error.png` });
  result.checks.push("transient backend read failure shows exactly one retry entry and no transcript");

  // 2) 正常 UI 单击重试一次：恢复正确角色、历史与输入框，且不重复消息。
  fixture.state.failProfile = false;
  await retry.click();
  await page.locator(".chat-transcript").waitFor();
  assert.equal(fixture.state.profileCalls, failedCalls + 1, "retry must issue exactly one further profile read");
  await page.locator("[data-chat-transcript]").waitFor();
  assert.ok(await page.getByText(roleName, { exact: true }).count() >= 1, "the recovered page must show the correct role name");
  const messages = page.locator("[data-message-id]");
  await waitFor(async () => (await messages.count()) === 3, "three history messages render after retry");
  const ids = await messages.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-message-id")));
  assert.equal(new Set(ids).size, ids.length, "retry must not duplicate history messages");
  for (const text of ["隔离历史提问一", "隔离历史回答一", "隔离历史提问二"]) {
    assert.equal(await page.getByText(text, { exact: true }).count(), 1, `${text} must appear exactly once`);
  }
  // 开发态挂载副作用可能重复触发读取；验收点是历史没有被重复渲染，而不是请求次数。
  assert.ok(fixture.state.historyCalls >= 1, "history must be requested after recovery");
  assert.equal(await page.getByLabel("聊天输入").count(), 1);
  result.screenshots.push(`${output}/recovered.png`);
  await page.screenshot({ path: `${output}/recovered.png` });
  result.checks.push("one retry click restores the correct role, history and composer with no duplicated message");

  // 3) 恢复后不再残留失败入口。
  assert.equal(await page.getByRole("button", { name: "重试", exact: true }).count(), 0);
  assert.equal(await page.locator(".chat-transcript").count(), 1);
  assert.ok(result.expectedConsole.some(text => text.includes("ERR_CONNECTION_REFUSED")), "the reproduced failure must be visible in the console");
  assert.deepEqual(result.errors, []);
} catch (error) {
  result.failure = error.message;
  throw error;
} finally {
  await browser?.close();
  if (frontend.exitCode === null) { const stopped = once(frontend, "exit"); process.kill(-frontend.pid, "SIGTERM"); await stopped; }
  result.closed = true;
  await writeFile(`${output}/result.json`, JSON.stringify(result, null, 2));
}
console.log(JSON.stringify(result, null, 2));
assert.equal(result.externalRequests, 0);
