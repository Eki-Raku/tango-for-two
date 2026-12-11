// T2-TEST-MOBILE：真实手机条件下的布局与触控验收。使用 Chromium 设备仿真，不伪称物理真机。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright";
import { accountId, createMobileFixture, roleName } from "./mobile-layout.fixture.mjs";

import { pickOpenPort } from "./runtime-behavior-harness.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = process.env.T2_MOBILE_EVIDENCE_DIR || `${root}/output/playwright/mobile-layout`;
const port = await pickOpenPort();
const origin = `http://127.0.0.1:${port}`, backend = "https://mobile-fixture.invalid";
const DEVICE = "Pixel 7";
const descriptor = devices[DEVICE];
const KEYBOARD_HEIGHT = 420;
// 依赖预构建冷启动、以及离开页面时主动取消的轮询，都不算本次验收的意外错误。
const EXPECTED_CONSOLE = [/Outdated Optimize Dep/, /status of 504/, /status of 404/, /AbortError: signal is aborted/];
const PRIMARY_SCENES = ["联络", "日程", "记忆", "能力"];
const SECONDARY_SCENES = ["角色", "任务", "设置", "账号"];
await mkdir(output, { recursive: true });
const frontend = spawn("npm", ["run", "dev", "--", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
  cwd: root, env: { ...process.env, VITE_T2_BACKEND_URL: backend, VITE_T2_BROWSER_BACKEND_URL: backend }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
for (const stream of [frontend.stdout, frontend.stderr]) stream.on("data", chunk => { logs = (logs + chunk).slice(-3000); });
const result = {
  mode: "normal local pages; isolated synthetic HTTP fixture",
  account: accountId, role: roleName,
  device: { name: DEVICE, engine: "Chromium (Playwright device emulation)", physicalDevice: false,
    viewport: descriptor.viewport, deviceScaleFactor: descriptor.deviceScaleFactor, isMobile: true, hasTouch: true, userAgent: descriptor.userAgent },
  limitations: [
    "软键盘无法在浏览器仿真中真实弹出：改为收缩视口高度模拟键盘占位，只验证输入区保持可见且不被导航遮挡。",
    "桌面窄视口结论与本次仿真设备结论分列；本卡只报告仿真设备，不主张物理真机。",
  ],
  checks: [], screenshots: [], expectedConsole: [], errors: [], externalRequests: 0, closed: false,
};
let browser;
async function poll(check, message) { for (let attempt = 0; attempt < 150; attempt++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 100)); } throw new Error(message); }
async function noHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, `${label} must not scroll horizontally (overflow ${overflow}px)`);
}
function attach(page) {
  page.setDefaultTimeout(15000);
  page.on("pageerror", error => result.errors.push(error.message));
  page.on("console", message => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (EXPECTED_CONSOLE.some(pattern => pattern.test(text))) result.expectedConsole.push(text);
    else result.errors.push(text);
  });
}
const intersects = (a, b) => Boolean(a && b) && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
try {
  await poll(async () => { try { return (await fetch(`${origin}/t2-config.json`)).ok; } catch { return false; } }, `frontend startup: ${logs}`);
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {}) });
  const fixture = createMobileFixture();
  const newContext = async (init) => {
    const context = await browser.newContext({ ...descriptor, reducedMotion: "reduce" });
    if (init) await context.addInitScript(init, { backend });
    await context.route("**/*", route => {
      const url = route.request().url();
      if (url.startsWith(`${backend}/api/`)) return fixture.handle(route);
      if (url.startsWith(origin) || url.startsWith("data:") || url.startsWith("blob:")) return route.continue();
      result.externalRequests += 1; return route.abort();
    });
    return context;
  };

  // 未登录：从欢迎页打开登录表单，再切到手机号输入。
  const anon = await newContext();
  const landing = await anon.newPage(); attach(landing);
  await landing.goto(origin, { waitUntil: "domcontentloaded" });
  await landing.waitForTimeout(2000);
  result.expectedConsole.length = 0;
  await landing.goto(origin, { waitUntil: "domcontentloaded" });
  assert.equal(new URL(landing.url()).pathname, "/");
  await landing.getByRole("button", { name: "登录或注册", exact: true }).click();
  await landing.locator('.t2-opening[data-face="back"]').waitFor();
  await landing.getByRole("heading", { name: "登录或注册", exact: true }).waitFor();
  assert.equal(await landing.locator(".t2-entry-auth").evaluate(node => getComputedStyle(node).animationName), "none");
  await landing.getByRole("button", { name: "返回", exact: true }).waitFor();
  await landing.getByRole("button", { name: "手机", exact: true }).click();
  const tel = landing.getByPlaceholder("+8613800138000");
  await tel.waitFor();
  assert.equal(await tel.getAttribute("type"), "tel");
  assert.equal(await tel.getAttribute("inputmode"), "tel");
  await noHorizontalOverflow(landing, "login-back");
  await landing.screenshot({ path: `${output}/login-phone.png` });
  result.screenshots.push(`${output}/login-phone.png`);
  await landing.keyboard.press("Escape");
  await landing.locator('.t2-opening[data-face="front"]').waitFor();
  result.checks.push("unauthenticated: the welcome screen opens the unified login form, phone channel shows a tel input, Esc returns to the welcome screen");
  await anon.close();

  // 已登录：聊天输入、功能菜单、角色入口，以及键盘占位下的可见性。
  const authed = await newContext(({ backend }) => {
    localStorage.setItem("t2_auth_session_v2", JSON.stringify({ version: 2, backendScope: backend, tokenVersion: 1,
      accessToken: "isolated-fixture-access", sessionId: "isolated-fixture-session" }));
    localStorage.setItem("theme", "light");
  });
  const chat = await authed.newPage(); attach(chat);
  await chat.goto(`${origin}/chat`, { waitUntil: "domcontentloaded" });
  await chat.locator(".chat-transcript").waitFor();
  const composer = chat.getByLabel("聊天输入");
  await composer.waitFor();
  await poll(async () => (await chat.locator("[data-message-id]").count()) === 3, "history renders on the phone viewport");
  await noHorizontalOverflow(chat, "chat");
  const primaryNav = chat.getByRole("navigation", { name: "主导航", exact: true });
  await primaryNav.waitFor();
  for (const label of PRIMARY_SCENES) assert.equal(await primaryNav.getByText(label, { exact: true }).count(), 1, `${label} primary entry`);
  const navTrigger = chat.getByRole("button", { name: "更多空间", exact: true });
  await navTrigger.waitFor();
  const composerBox = await composer.boundingBox();
  const primaryNavBox = await primaryNav.boundingBox();
  const navBox = await navTrigger.boundingBox();
  assert.ok(!intersects(composerBox, primaryNavBox), "the mobile bottom nav must not cover the composer");
  assert.ok(!intersects(composerBox, navBox), "the floating more trigger must not cover the composer");
  await chat.screenshot({ path: `${output}/chat.png` });
  result.screenshots.push(`${output}/chat.png`);
  result.checks.push("authenticated: transcript, composer, bottom nav and floating more trigger all render without horizontal overflow or overlap");

  await composer.click();
  await chat.setViewportSize({ width: descriptor.viewport.width, height: KEYBOARD_HEIGHT });
  await poll(async () => !(await primaryNav.isVisible()), "bottom nav hides cleanly on keyboard-shrunk height");
  await poll(async () => { const box = await composer.boundingBox(); return Boolean(box) && box.y >= 0 && box.y + box.height <= KEYBOARD_HEIGHT + 1; },
    "composer stays inside the keyboard-shrunk viewport");
  await chat.screenshot({ path: `${output}/chat-keyboard-simulated.png` });
  result.screenshots.push(`${output}/chat-keyboard-simulated.png`);
  await chat.setViewportSize(descriptor.viewport);
  result.checks.push("composer remains fully visible and unobstructed when the viewport shrinks to a keyboard-sized height");

  await navTrigger.click();
  const secondaryNav = chat.getByRole("navigation", { name: "次级导航", exact: true });
  const items = secondaryNav.getByRole("link");
  await poll(async () => (await items.count()) === SECONDARY_SCENES.length, "every secondary scene entry is reachable from the mobile more menu");
  for (const label of SECONDARY_SCENES) assert.equal(await secondaryNav.getByText(label, { exact: true }).count(), 1, `${label} entry`);
  assert.equal(await secondaryNav.getByRole("link", { name: /线上玩法/ }).count(), 0);
  await chat.screenshot({ path: `${output}/nav-open.png` });
  result.screenshots.push(`${output}/nav-open.png`);
  await secondaryNav.getByRole("link").filter({ has: chat.getByText("角色", { exact: true }) }).click();
  await chat.waitForURL("**/roles");
  await chat.waitForTimeout(800);
  await noHorizontalOverflow(chat, "roles");
  await chat.screenshot({ path: `${output}/roles.png` });
  result.screenshots.push(`${output}/roles.png`);
  result.checks.push(`mobile bottom nav exposes ${PRIMARY_SCENES.length} primary spaces and more menu exposes ${SECONDARY_SCENES.length} secondary destinations without overflow`);
  await chat.setViewportSize({ width: 320, height: 640 });
  await noHorizontalOverflow(chat, "roles at 320px");
  await authed.close();

  const restricted = await newContext(({ backend }) => {
    localStorage.setItem("t2_auth_session_v2", JSON.stringify({ version: 2, backendScope: backend, tokenVersion: 1,
      accessToken: "isolated-fixture-access", sessionId: "isolated-fixture-session" }));
  });
  await restricted.route(`${backend}/api/access/me`, route => route.fulfill({
    json: { code: 200, data: { permissions: ["chat.view", "diary.view", "profile.view"], menus: [] } },
  }));
  const limited = await restricted.newPage();
  attach(limited);
  await limited.goto(`${origin}/chat`, { waitUntil: "domcontentloaded" });
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 720 }]) {
    await limited.setViewportSize(viewport);
    const nav = limited.getByRole("navigation", { name: "主导航", exact: true });
    const diary = nav.getByRole("link", { name: "日记", exact: true });
    await diary.waitFor();
    assert.equal(await diary.getAttribute("href"), "/diary");
    assert.equal(await nav.getByRole("link", { name: "能力", exact: true }).count(), 0);
    assert.equal(await nav.getByRole("link", { name: "近况与日程", exact: true }).count(), 0);
    await noHorizontalOverflow(limited, `limited account at ${viewport.width}px`);
  }
  await restricted.close();
  result.checks.push("restricted account: mobile and desktop expose diary without exposing inaccessible capabilities or schedule");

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
