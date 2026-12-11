// 只比较正式构建的页面。两边使用同一组只读合成数据和固定时钟。
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { chromium } from "playwright";
import { preview } from "vite";
import { createChatRetryFixture } from "./chat-connection-retry.fixture.mjs";
import { createFixture as createScheduleFixture } from "./current-day-schedule.shell.fixture.mjs";
import { createGraphPreviewFixture } from "./memory-graph-preview.fixture.mjs";

const [baseline, candidate, reportDirectory] = process.argv.slice(2);
assert.ok(baseline && candidate && reportDirectory,
  "用法：node frontend/e2e/style-equivalence.mjs <基线构建目录> <候选构建目录> <验收输出目录>");
const backend = "https://style-fixture.invalid";
const output = resolve(reportDirectory);
const fixtures = {
  welcome: createGameFixture,
  chat: createGameFixture,
  offline: () => createGameFixture({ failProfile: true }),
  about: createGameFixture,
  schedule: createScheduleFixture,
  memory: createGraphPreviewFixture,
};
const cases = [
  ["welcome", 1440, 900, "light", "no-preference"],
  ["welcome", 390, 844, "dark"],
  ["welcome", 844, 390, "light"],
  ["chat", 1180, 757, "light"],
  ["chat", 390, 844, "dark"],
  ["chat", 896, 376, "light"],
  ["offline", 390, 844, "dark"],
  ["about", 1180, 757, "light", "no-preference"],
  ["about", 390, 844, "dark"],
  ["about", 1180, 757, "light", "reduce", "active"],
  ["schedule", 1180, 757, "light", "no-preference"],
  ["schedule", 390, 844, "dark"],
  ["memory", 390, 844, "dark"],
  ["memory", 896, 376, "light"],
];

function createGameFixture(options = {}) {
  const fixture = createChatRetryFixture({ failProfile: false, ...options });
  return {
    resume() { fixture.state.failProfile = false; },
    async handle(route) {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/access/me") {
        return route.fulfill({ json: { code: 200, data: {
          menus: [],
          permissions: ["chat.view", "chat.send", "events.view", "memories.view", "roles.view",
            "capabilities.view", "tasks.view", "settings.view", "settings.about.view", "profile.view"],
        } } });
      }
      assert.notEqual(path, "/api/chat/send", "样式核对只读取聊天");
      return fixture.handle(route);
    },
  };
}

async function snapshot(root, controls, filename) {
  await root.waitFor();
  await root.evaluate(async () => {
    await document.fonts.ready;
    await Promise.allSettled(document.getAnimations()
      .filter(animation => Number.isFinite(animation.effect.getComputedTiming().endTime))
      .map(animation => animation.finished));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const metrics = await Promise.all([root, ...controls].map(locator => locator.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return {
      rect: rect.toJSON(),
      scroll: [element.clientWidth, element.clientHeight, element.scrollWidth, element.scrollHeight],
      display: style.display,
      colors: [style.color, style.backgroundColor, style.borderTopColor, style.outlineColor],
      font: [style.fontFamily, style.fontSize, style.lineHeight],
      layers: [style.backgroundImage.replaceAll(location.origin, ""), style.boxShadow, style.transform, style.filter],
      outline: [style.outlineWidth, style.outlineStyle],
      focus: [element.tabIndex, element === document.activeElement, element.matches(":focus-visible")],
      hit: element.contains(hit),
    };
  })));
  await root.screenshot({ path: filename, animations: "disabled", caret: "hide", scale: "css" });
  return metrics;
}

async function waitForChatHistory(page) {
  await page.getByText("隔离历史提问二", { exact: true }).waitFor();
  assert.equal(await page.locator("[data-message-id]").count(), 3);
  // 头像占位会延迟出现。需要比较加载完成后的用户与角色占位。
  const fallbacks = page.locator("[data-chat-avatar] [data-slot=avatar-fallback]");
  await fallbacks.nth(2).waitFor();
  assert.equal(await fallbacks.count(), 3);
}

const actions = {
  async welcome(page, capture) {
    const enter = page.getByRole("button", { name: "登录或注册", exact: true });
    const opening = page.locator(".t2-opening");
    await capture("front", enter, opening, page.locator(".t2-entry-record"));
    await enter.click();
    const input = page.getByPlaceholder("you@example.com");
    await input.waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute("placeholder") === "you@example.com");
    await capture("email", input, page.locator(".t2-entry-auth"));
    await page.getByRole("button", { name: "手机", exact: true }).click();
    const phone = page.getByPlaceholder("+8613800138000");
    assert.equal(await phone.getAttribute("type"), "tel");
    await capture("phone", page.locator(".t2-entry-auth"), phone);
    await page.keyboard.press("Escape");
    await enter.waitFor();
    assert.equal(await opening.getAttribute("data-face"), "front");
  },
  async chat(page, capture) {
    const transcript = page.locator(".chat-transcript");
    const input = page.getByLabel("聊天输入");
    await waitForChatHistory(page);
    await capture("transcript", transcript);
    await input.click();
    await input.fill("合成草稿");
    const more = page.getByRole("button", { name: "更多空间", exact: true });
    const composer = page.locator(".chat-composer-dock");
    await capture("composer", composer, input);
    if (await more.isVisible()) {
      await more.click();
      const nav = page.getByRole("navigation", { name: "次级导航", exact: true });
      const roles = nav.getByRole("link").filter({ has: page.getByText("角色", { exact: true }) });
      await capture("more", nav, roles);
      await roles.click();
      await page.waitForURL("**/roles");
    }
  },
  async offline(page, capture, fixture) {
    await page.getByText("无法连接后端服务，请检查连接地址或稍后重试", { exact: true }).waitFor();
    const retry = page.getByRole("button", { name: "重试", exact: true });
    await capture("retry", retry);
    fixture.resume();
    await retry.click();
    await waitForChatHistory(page);
    await capture("recovered", page.locator(".chat-transcript"));
  },
  async about(page, capture) {
    const details = page.locator(".about-diagnostics");
    const summary = details.locator("summary");
    await capture("collapsed", summary);
    await summary.focus();
    await page.keyboard.press("Enter");
    assert.equal(await details.getAttribute("open"), "");
    await details.getByRole("button", { name: "复制诊断信息", exact: true }).click({ trial: true });
    // 诊断数据包含两种构建各自的时间戳。日期之外的版面由几何和摘要区域验证。
    await capture("expanded", summary.locator(".about-diagnostics-title"), summary,
      details.locator(".about-diagnostics-actions"));
    await page.keyboard.press("Enter");
    assert.equal(await details.getAttribute("open"), null);
  },
  async schedule(page, capture) {
    const overview = page.getByRole("region", { name: "安排速览" });
    const locate = page.getByRole("button", { name: "回到现在", exact: true });
    await overview.getByRole("heading", { name: "上午课程", exact: true }).waitFor();
    await capture("overview", overview, locate);
    const monthEntry = page.getByRole("button", { name: "月度安排", exact: true });
    if (await monthEntry.isVisible()) await monthEntry.click();
    const item = page.locator(".schedule-month-item").first();
    const summary = item.locator("summary");
    await capture("collapsed", summary);
    await summary.click();
    assert.equal(await item.getAttribute("open"), "");
    await capture("expanded", item, summary);
  },
  async memory(page, capture) {
    const nodes = page.locator("[data-memory-node-core]");
    await nodes.first().waitFor();
    const visible = await nodes.evaluateAll(elements => elements.findIndex(node => {
      const bounds = node.getBoundingClientRect();
      const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      return hit?.closest("[data-memory-node]") === node.closest("[data-memory-node]");
    }));
    assert.ok(visible >= 0, "可见画布上需要有实际可点的记忆节点");
    await nodes.nth(visible).tap();
    const preview = page.locator("[data-memory-preview]");
    await preview.locator("[data-preview-open-detail]").tap();
    const dialog = page.getByRole("dialog");
    const close = dialog.getByRole("button", {name: "关闭记忆详情", exact: true});
    await capture("detail", dialog, close);
    const { x, y, width, height } = await close.boundingBox();
    assert.ok(x >= 12 && y >= 24 && width >= 44 && height >= 44);
    await page.touchscreen.tap(x + width / 2, y + 2);
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await preview.isVisible());
  },
};

async function runCase(browser, origin, directory, definition) {
  const [scenario, width, height, colorScheme, reducedMotion = "reduce", forcedColors = "none"] = definition;
  const name = [scenario, width, height, colorScheme, reducedMotion, forcedColors].join("-");
  const context = await browser.newContext({
    viewport: { width, height }, colorScheme, reducedMotion, forcedColors,
    hasTouch: scenario === "memory" || width < 500,
    timezoneId: "Asia/Taipei", locale: "zh-CN", serviceWorkers: "block",
  });
  const errors = [];
  const fixture = fixtures[scenario]();
  const snapshots = [];
  const paths = { welcome: "/", chat: "/chat", offline: "/chat", about: "/settings?tab=about&view=detail",
    memory: "/memory", schedule: "/schedule" };
  try {
    await context.addInitScript(({ backend, signedIn, insets }) => {
      localStorage.setItem("theme", "system");
      if (signedIn) localStorage.setItem("t2_auth_session_v2", JSON.stringify({
        version: 2, backendScope: backend, tokenVersion: 1, accessToken: "synthetic-style-access",
        sessionId: "synthetic-style-session",
      }));
      if (insets) addEventListener("DOMContentLoaded", () => {
        document.documentElement.style.setProperty("--safe-top", "24px");
        document.documentElement.style.setProperty("--safe-right", "16px");
        document.documentElement.style.setProperty("--safe-bottom", "24px");
        document.documentElement.style.setProperty("--safe-left", "12px");
      }, { once: true });
    }, { backend, signedIn: scenario !== "welcome", insets: scenario === "memory" });
    await context.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin === backend && url.pathname.startsWith("/api/")) {
        if (url.pathname === "/api/runtime-version") return route.fulfill({ json: { commit: "synthetic" } });
        return fixture.handle(route);
      }
      if (url.origin === origin && url.pathname === "/t2-config.json") {
        return route.fulfill({ json: { backendPath: backend } });
      }
      if (url.origin === origin || ["blob:", "data:"].includes(url.protocol)) return route.continue();
      errors.push("阻止非夹具请求 " + url.origin + url.pathname);
      return route.abort();
    });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.clock.setFixedTime(new Date("2026-10-10T01:30:00Z"));
    await page.goto(origin + paths[scenario]);
    await page.waitForFunction(scheme => document.documentElement.classList.contains("dark") === (scheme === "dark"), colorScheme);
    await actions[scenario](page, async (state, root, ...controls) => {
      const filename = resolve(directory, name + "-" + state + ".png");
      snapshots.push({ state, filename, metrics: await snapshot(root, controls, filename) });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name + "-" + state);
    }, fixture);
    assert.deepEqual(errors, []);
    return { name, snapshots };
  } catch (error) {
    await context.pages()[0]?.screenshot({ path: resolve(directory, name + "-failed.png") }).catch(() => {});
    throw new Error(name + ": " + error.message, { cause: error });
  } finally {
    await context.close();
  }
}

async function start(directory) {
  const build = resolve(directory);
  const server = await preview({ root: dirname(build), configFile: false, build: { outDir: basename(build) },
    preview: { host: "127.0.0.1", port: 0 } });
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  return { server, origin: "http://127.0.0.1:" + address.port };
}

const sides = [];
const results = [];
let browser;
try {
  for (const [name, build] of [["baseline", baseline], ["candidate", candidate]]) {
    const directory = resolve(output, name);
    await mkdir(directory, { recursive: true });
    sides.push({ ...await start(build), directory });
  }
  browser = await chromium.launch();
  for (const definition of cases) {
    const [first, second] = sides;
    const before = await runCase(browser, first.origin, first.directory, definition);
    const after = await runCase(browser, second.origin, second.directory, definition);
    for (const [index, prior] of before.snapshots.entries()) {
      const next = after.snapshots[index];
      const label = before.name + "-" + prior.state;
      assert.equal(next?.state, prior.state, label);
      assert.deepEqual(next.metrics, prior.metrics, label + " 的尺寸、命中、焦点或样式发生变化");
      const [beforePng, afterPng] = await Promise.all([prior.filename, next.filename].map(filename => readFile(filename)));
      assert.ok(beforePng.equals(afterPng), label + " 的关键区域像素发生变化");
    }
    assert.equal(after.snapshots.length, before.snapshots.length);
    results.push(after);
    console.log(before.name + "：" + before.snapshots.length + " 个状态一致");
  }
} finally {
  await browser?.close();
  await Promise.all(sides.map(({ server }) => new Promise(resolve => server.httpServer.close(resolve))));
  if (sides.length) await writeFile(resolve(output, "result.json"), JSON.stringify(results, null, 2) + "\n");
}
