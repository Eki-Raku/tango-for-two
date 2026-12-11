// 沿正常 /schedule 应用壳验收；会话及全部接口为合成，不代替真实登录业务验收。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { backend, createFixture } from "./current-day-schedule.shell.fixture.mjs";

import { pickOpenPort } from "./runtime-behavior-harness.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const brandModule = `/@fs${fileURLToPath(new URL("../../config/public-brand.json", import.meta.url))}`;
const port = await pickOpenPort();
const output = `${root}/output/playwright/current-day-schedule-dst`, origin = `http://127.0.0.1:${port}`;
await mkdir(output, { recursive: true });
const frontend = spawn("npm", ["run", "dev", "--", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
  cwd: root, env: { ...process.env, VITE_T2_BACKEND_URL: backend }, detached: true, stdio: ["ignore", "pipe", "pipe"],
});
let logs = "", browser, page;
for (const stream of [frontend.stdout, frontend.stderr]) stream.on("data", chunk => { logs = (logs + chunk).slice(-3000); });
const fixture = createFixture();
const result = { mode: "normal /schedule application shell; synthetic session and HTTP fixture", screenshots: [],
  checks: [], layouts: [], errors: [], blocked: [], realBackendRequests: 0, realLoginDataAcceptance: false };
try {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch(`${origin}/t2-config.json`);
      if (response.ok) { result.runtimeConfig = await response.json(); break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(result.runtimeConfig?.backendPath, backend, `backend scope/startup: ${logs}`);
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1180, height: 757 }, reducedMotion: "reduce" });
  await context.addInitScript(({ backend }) => {
    localStorage.setItem("t2_auth_session_v2", JSON.stringify({ version: 2, backendScope: backend, tokenVersion: 1,
      accessToken: "isolated-schedule-access", sessionId: "isolated-schedule-session" }));
    localStorage.setItem("theme", "light");
  }, { backend });
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === backend && url.pathname.startsWith("/api/")) return fixture.handle(route);
    const localStatic = ["script", "stylesheet", "font"].includes(route.request().resourceType())
      && (["/app/", "/node_modules/", "/@vite/", "/@id/", "/@react-refresh", "/@react-router/", "/assets/", "/fonts/"].some(prefix => url.pathname.startsWith(prefix))
        || url.pathname === brandModule);
    if (url.origin === origin && route.request().method() === "GET"
      && (localStatic || ["/schedule", "/t2-config.json", "/logo.svg", "/brand/wordmark.svg", "/skins/red-seal/paper-grain.svg"].includes(url.pathname))) return route.continue();
    result.blocked.push({ url: url.href, method: route.request().method(), resourceType: route.request().resourceType() });
    return route.abort();
  });
  page = await context.newPage();
  page.setDefaultTimeout(12000);
  await page.clock.setFixedTime(new Date("2026-10-10T01:30:00Z"));
  page.on("pageerror", error => result.errors.push(error.message));
  await page.goto(`${origin}/schedule`, { waitUntil: "domcontentloaded" });
  const overview = page.getByRole("region", { name: "安排速览" });
  await overview.getByRole("heading", { name: "上午课程", exact: true }).waitFor();
  await page.locator(".schedule-month-item").first().waitFor();
  assert.equal(new URL(page.url()).pathname, "/schedule");
  assert.equal(await page.locator("vite-error-overlay").count(), 0);
  result.checks.push("正常路由/鉴权初始化/AppConfig/应用壳读取成功；backendScope 与 t2-config 匹配；月历 ready 且角色 ID 一致");
  const baselineFonts = new Map();
  for (const width of [1180, 800, 390]) for (const percent of [100, 200]) {
    await page.setViewportSize({ width, height: 757 });
    await page.evaluate(percent => {
      for (const [el, style] of window.scheduleTextStyles ?? []) {
        if (style === null) el.removeAttribute("style"); else el.setAttribute("style", style);
      }
      window.scheduleTextStyles = [...document.querySelectorAll("body, body *")].map(el => [el, el.getAttribute("style")]);
      if (percent === 200) {
        const metrics = window.scheduleTextStyles.map(([el]) => ({ el, font: getComputedStyle(el).fontSize, line: getComputedStyle(el).lineHeight }));
        for (const { el, font, line } of metrics) {
          if (!(el instanceof HTMLElement || el instanceof SVGElement)) continue;
          el.style.fontSize = `${parseFloat(font) * 2}px`;
          if (line.endsWith("px")) el.style.lineHeight = `${parseFloat(line) * 2}px`;
        }
      }
      document.querySelector(".today-schedule-page").scrollTop = 0;
      document.querySelector(".schedule-day-column").scrollTop = 0;
    }, percent);
    const layout = await page.evaluate(() => {
      const box = el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom }; };
      const scroller = document.querySelector(".today-schedule-page"), overview = document.querySelector(".role-day-schedule-focus");
      return { scrollWidth: scroller.scrollWidth, clientWidth: scroller.clientWidth, overview: box(overview),
        titleFont: getComputedStyle(overview.querySelector("h3")).fontSize,
        locate: box(document.querySelector(".role-day-schedule-locate")),
        month: box(document.querySelector(".schedule-month .schedule-section-heading")),
        monthEntry: document.querySelector(".role-day-schedule-month") ? box(document.querySelector(".role-day-schedule-month")) : null };
    });
    result.layouts.push({ width, height: 757, textPercent: percent, ...layout });
    assert.ok(layout.scrollWidth <= layout.clientWidth + 1, `horizontal overflow ${width}/${percent}`);
    assert.ok(layout.locate.bottom <= 757, `locate outside first screen ${width}/${percent}`);
    if (width <= 900) {
      assert.ok(layout.monthEntry?.width > 0 && layout.monthEntry.y >= 0 && layout.monthEntry.bottom <= 757,
        `month entry outside first screen ${width}/${percent}`);
    } else {
      assert.ok(layout.month.width > 0 && layout.month.y >= 0 && layout.month.bottom <= 757,
        `month column outside first screen ${width}/${percent}`);
    }
    if (width >= 800) assert.ok(layout.overview.bottom <= 757, `current and next outside first screen ${width}/${percent}`);
    const titleFont = parseFloat(layout.titleFont);
    if (percent === 100) baselineFonts.set(width, titleFont);
    else assert.equal(titleFont, 2 * baselineFonts.get(width), "真实文字尺寸加倍，而不只更改 rem 根字号");
    const path = `${output}/shell-${width}x757-text${percent}-synthetic.png`;
    await page.screenshot({ path }); result.screenshots.push({ path, viewport: { width, height: 757 }, textPercent: percent,
      textMethod: "test user style doubles computed font-size/line-height; not OS font or browser zoom", data: "synthetic", route: "/schedule" });
    if (width <= 900) {
      const monthEntry = page.getByRole("button", { name: "月度安排", exact: true });
      await page.getByRole("button", { name: "回到现在", exact: true }).focus();
      await page.keyboard.press("Tab");
      assert.equal(await monthEntry.evaluate(el => el === document.activeElement), true, "月度入口紧随当前定位，原生 Tab 可达");
      await page.keyboard.press("Enter");
      assert.equal(await page.getByRole("region", { name: "月度安排", exact: true }).evaluate(el => el === document.activeElement), true);
    }
    assert.ok(await page.locator(".schedule-month .schedule-section-heading").evaluate(el => {
      const r = el.getBoundingClientRect(); return r.y >= 0 && r.bottom <= innerHeight;
    }), `month navigation reachable ${width}/${percent}`);
    if (width === 800 && percent === 200) {
      const path = `${output}/shell-month-800x757-text200-synthetic.png`;
      await page.screenshot({ path }); result.screenshots.push({ path, viewport: { width, height: 757 }, textPercent: percent,
        textMethod: "doubled computed font-size/line-height", data: "synthetic", route: "/schedule", action: "keyboard Enter on 月度安排" });
    }
    await page.evaluate(() => {
      document.querySelector(".today-schedule-page").scrollTop = 0;
      document.querySelector(".schedule-day-column").scrollTop = 0;
    });
    const locate = page.getByRole("button", { name: "回到现在", exact: true });
    await locate.focus();
    await page.keyboard.press("Space");
    assert.equal(await page.locator('[aria-current="time"]').evaluate(el => el === document.activeElement), true);
  }
  result.checks.push("1180×757、800×757、390×757，各 100%/200% 文字：无横向溢出，当前定位首屏可见；桌面月度列直接可见，窄屏 Enter 到月度安排，Space 回到当前项");
  assert.deepEqual(result.errors, []);
  assert.deepEqual(fixture.state.blocked, []);
  assert.deepEqual(result.blocked, []);
  assert.ok(fixture.state.requests.every(request => request.method === "GET"
    || (request.method === "POST" && ["/api/system/config", "/api/role/detail"].includes(request.path))));
  result.passed = true;
} catch (error) {
  result.failure = error.message;
  if (page) { await page.screenshot({ path: `${output}/shell-failure-synthetic.png` }).catch(() => {}); }
  throw error;
} finally {
  await browser?.close();
  if (frontend.exitCode === null) {
    const stopped = once(frontend, "exit"); process.kill(-frontend.pid, "SIGTERM"); await stopped;
  }
  result.requests = fixture.state.requests; result.unmatchedApi = fixture.state.blocked;
  await writeFile(`${output}/shell-report.json`, JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
}
