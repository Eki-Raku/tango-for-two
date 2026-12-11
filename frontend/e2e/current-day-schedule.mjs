// 真实组件的隔离浏览器回归，全部为合成日程；不加载账户、模型或 COS。
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import tailwindcss from "@tailwindcss/vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = `${root}/output/playwright/current-day-schedule`;
await mkdir(output, { recursive: true });
const server = await createServer({
  configFile: false, envDir: false, root, cacheDir: "node_modules/.vite/current-day-schedule",
  optimizeDeps: { include: ["react", "react-dom/client", "react/jsx-runtime", "radix-ui", "lucide-react", "@radix-ui/react-slot", "class-variance-authority", "clsx", "tailwind-merge"] },
  resolve: { dedupe: ["react", "react-dom"], alias: { "~": `${root}/app` } },
  server: { host: "127.0.0.1", port: 0 },
  plugins: [tailwindcss(), { name: "current-day-schedule-fixture", configureServer(vite) {
    vite.middlewares.use("/schedule-fixture", (_req, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>日程隔离回归 · 合成数据</title><div id="root"></div><script type="module" src="/e2e/current-day-schedule.fixture.tsx"></script></html>');
    });
  } }],
});
const errors = [], blockedRequests = [], requests = [], checks = [], screenshots = [];
let browser;
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true });
  async function pageFor(name, options = {}, time = name === "unknown" ? "2026-10-10T02:30:00Z" : "2026-10-10T01:30:00Z") {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
    const page = await context.newPage();
    await page.clock.install({ time: new Date(time) });
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", msg => { if (msg.type() === "error") errors.push(`${msg.text()} ${msg.location().url}`); });
    await page.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      requests.push({ origin: url.origin, path: url.pathname, method: request.method() });
      if (url.origin === new URL(origin).origin && url.pathname === "/t2-config.json") {
        await route.fulfill({ json: { backendPath: "https://schedule-fixture.invalid" } });
        return;
      }
      if (url.origin !== new URL(origin).origin || url.pathname.startsWith("/api")) {
        blockedRequests.push(request.url());
        await route.abort();
      } else await route.continue();
    });
    await page.goto(`${origin}schedule-fixture?case=${name}`);
    await page.getByRole("heading", { name: "今日日程", exact: true }).waitFor();
    assert.equal(await page.locator("vite-error-overlay").count(), 0);
    return page;
  }
  const overview = page => page.getByRole("region", { name: "安排速览" });
  const currentRow = page => page.locator('[data-schedule-current="true"]');
  async function screenshot(page, name) {
    const path = `${output}/${name}-synthetic.png`;
    await page.screenshot({ path });
    screenshots.push({ path, data: "synthetic", viewport: page.viewportSize() });
  }
  async function visibleInViewport(locator, page) {
    const box = await locator.boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= page.viewportSize().height, JSON.stringify(box));
  }
  async function setCase(page, name) {
    await page.evaluate(name => window.dispatchEvent(new CustomEvent("schedule-fixture-update", { detail: name })), name);
  }

  const page = await pageFor("known");
  await overview(page).getByRole("heading", { name: "上午课程", exact: true }).waitFor();
  assert.match(await overview(page).innerText(), /下一项已知计划[\s\S]*午餐/);
  assert.match(await page.locator(".role-day-schedule-context").innerText(), /2026年10月10日[\s\S]*Asia\/Shanghai/);
  assert.equal(await page.locator(".today-schedule-row").count(), 17);
  assert.equal(await currentRow(page).getAttribute("aria-current"), "time");
  await visibleInViewport(overview(page), page);
  assert.equal(await page.locator(".today-schedule-page").evaluate(el => el.scrollTop), 0);
  await screenshot(page, "desktop-1280x800-current");
  checks.push("首屏显示日期、角色时区、当前计划和跳过未知的下一计划；全天 17 段保留");

  const locate = page.getByRole("button", { name: "回到现在", exact: true });
  await page.keyboard.press("Tab");
  assert.equal(await locate.evaluate(el => document.activeElement === el), true);
  await page.keyboard.press("Enter");
  assert.equal(await currentRow(page).evaluate(el => document.activeElement === el), true);
  await visibleInViewport(currentRow(page), page);
  await screenshot(page, "desktop-1280x800-located");
  await locate.focus();
  await page.keyboard.press("Space");
  assert.equal(await currentRow(page).evaluate(el => document.activeElement === el), true);
  checks.push("Tab / Enter / Space 定位并聚焦服务端当前行");

  await page.locator(".today-schedule-page").evaluate(el => { el.scrollTop = 900; });
  const scrollBefore = await page.locator(".today-schedule-page").evaluate(el => el.scrollTop);
  await setCase(page, "refresh");
  assert.equal(await page.locator(".today-schedule-row").count(), 17);
  await setCase(page, "updated");
  await overview(page).getByRole("heading", { name: "午餐", exact: true }).waitFor();
  const scrollAfter = await page.locator(".today-schedule-page").evaluate(el => el.scrollTop);
  assert.ok(Math.abs(scrollAfter - scrollBefore) <= 1, JSON.stringify({ scrollBefore, scrollAfter }));
  assert.equal(await currentRow(page).evaluate(el => document.activeElement === el), false);
  checks.push({ name: "同日后台刷新保留滚动且不抢焦点", scrollBefore, scrollAfter });

  const unknown = await pageFor("unknown");
  await overview(unknown).getByRole("heading", { name: "未知", exact: true }).waitFor();
  assert.match(await overview(unknown).innerText(), /午餐/);
  assert.equal(await currentRow(unknown).getByRole("heading", { name: "未知", exact: true }).count(), 1);
  await unknown.getByRole("button", { name: "回到现在" }).click();
  await visibleInViewport(currentRow(unknown), unknown);
  checks.push("当前未知明确标注且可定位；下一计划跳过连续未知");

  const last = await pageFor("last", {}, "2026-10-10T15:30:00Z");
  assert.match(await overview(last).innerText(), /准备休息[\s\S]*今天没有后续已知安排/);
  await last.getByRole("button", { name: "回到现在" }).click();
  await visibleInViewport(currentRow(last), last);
  const midnight = await pageFor("midnight", {}, "2026-10-09T16:00:00Z");
  assert.match(await overview(midnight).innerText(), /休息[\s\S]*早餐/);
  assert.equal(await midnight.locator(".today-schedule-row").first().getAttribute("aria-current"), "time");
  checks.push("最后一项不环回次日；角色午夜采用服务端第一项");

  for (const name of ["tokyo", "los-angeles"]) {
    const zoned = await pageFor(name, { timezoneId: "Europe/London" });
    assert.equal(await zoned.getByRole("status").filter({ hasText: /过期|待刷新|显示上次日程/ }).count(), 0);
    assert.equal(await zoned.getByRole("button", { name: "回到现在" }).isEnabled(), true);
    assert.match(await zoned.locator(".role-day-schedule-context").innerText(), name === "tokyo" ? /Asia\/Tokyo/ : /2026年10月9日[\s\S]*America\/Los_Angeles/);
  }
  checks.push("浏览器伦敦时区、角色东京/洛杉矶时区和不同日期均沿服务端索引");

  for (const name of ["expired", "stale"]) {
    const cached = await pageFor(name);
    await cached.getByRole("status").filter({ hasText: /日程已过期|显示上次日程/ }).waitFor();
    assert.match(await overview(cached).innerText(), /上次读取时的计划[\s\S]*下一项已知计划[\s\S]*待刷新/);
    assert.equal(await cached.getByRole("button", { name: "回到现在" }).isDisabled(), true);
    assert.equal(await currentRow(cached).getAttribute("aria-current"), null);
    assert.equal(await cached.locator(".today-schedule-row").count(), 17);
    if (name === "expired") await screenshot(cached, "desktop-1280x800-expired");
  }
  checks.push("过期/失败缓存明确为上次计划，保留时间轴，不宣称实时当前或下一安排");

  const failure = await pageFor("failure");
  assert.match(await failure.getByRole("status").filter({ hasText: "今日日程暂时无法读取" }).innerText(), /今日日程暂时无法读取/);
  assert.equal(await overview(failure).count(), 0);
  await screenshot(failure, "desktop-1280x800-failure");
  const loading = await pageFor("loading");
  assert.match(await loading.locator(".role-day-schedule-state").innerText(), /正在读取今日日程/);
  for (const [name, label] of [["pending", "正在安排这一天"], ["retrying", "正在重新梳理这一天"], ["unavailable", "这一天的细化日程暂不可用"]]) {
    await setCase(loading, name);
    await loading.getByText(label, { exact: true }).waitFor();
    assert.equal(await overview(loading).count(), 0);
  }
  await setCase(loading, "no-current");
  await overview(loading).getByRole("heading", { name: "暂无法确定", exact: true }).waitFor();
  assert.equal(await loading.getByRole("button", { name: "回到现在" }).isDisabled(), true);
  checks.push("首载失败、加载、生成状态及无当前索引不会显示虚构安排");

  const mobile = await pageFor("unknown", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await overview(mobile).getByRole("heading", { name: "未知", exact: true }).waitFor();
  await visibleInViewport(overview(mobile), mobile);
  const mobileLocate = mobile.getByRole("button", { name: "回到现在" });
  const touchBox = await mobileLocate.boundingBox();
  assert.ok(touchBox.width >= 44 && touchBox.height >= 44);
  await screenshot(mobile, "mobile-390x844-unknown");
  await mobileLocate.tap();
  await visibleInViewport(currentRow(mobile), mobile);
  await screenshot(mobile, "mobile-390x844-located");
  await mobile.setViewportSize({ width: 320, height: 568 });
  await mobile.locator(".today-schedule-page").evaluate(el => { el.scrollTop = 0; });
  await visibleInViewport(overview(mobile), mobile);
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await mobile.locator(".today-schedule-page").evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await mobile.evaluate(() => document.documentElement.classList.add("dark"));
  // 等待共享控件的主题色过渡结束后留存静态截图。
  await mobile.waitForTimeout(250);
  await screenshot(mobile, "narrow-320x568-dark");
  const accessibility = await new AxeBuilder({ page }).analyze();
  assert.deepEqual(accessibility.violations.map(v => ({ id: v.id, impact: v.impact })), []);
  const mobileAccessibility = await new AxeBuilder({ page: mobile }).analyze();
  assert.deepEqual(mobileAccessibility.violations.map(v => ({ id: v.id, impact: v.impact })), []);
  checks.push("390/320px 手机首屏与触控，窄屏无横向溢出，桌面/深色手机 axe 零违规");

  assert.deepEqual(errors, []);
  assert.deepEqual(blockedRequests, []);
  assert.ok(requests.every(request => request.method === "GET" && !request.path.startsWith("/api")));
  const report = { passed: true, data: "synthetic", checks, screenshots, errors, blockedRequests,
    requestCount: requests.length, realBackendRequests: 0, processesClosedInFinally: true };
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  await server.close();
}
