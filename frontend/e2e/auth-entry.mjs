// 实际标题/认证路由与表单；仅使用合成会话和验证码响应。
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = process.env.T2_ENTRY_OUTPUT || `${root}/output/playwright/auth-entry`;
await mkdir(output, { recursive: true });
const server = await createServer({ root, configFile: false, envDir: false,
  cacheDir: "output/playwright/.vite/auth-entry", resolve: { dedupe: ["react", "react-dom"], alias: { "~": `${root}/app` } },
  server: { host: "127.0.0.1", port: 0 }, plugins: [tailwindcss(), { name: "auth-entry", configureServer(vite) {
    vite.middlewares.use("/t2-config.json", (_req, res) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ backendPath: "https://synthetic.invalid" })); });
    vite.middlewares.use("/auth-entry", (_req, res) => { res.setHeader("Content-Type", "text/html"); res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>Tango for Two</title><div id="root"></div><script type="module" src="/e2e/auth-send-scope.fixture.tsx"></script></html>'); });
  } }] });
let browser;
const report = { cases: [], errors: [], externalRequests: [] };
/** @type {[string, import("playwright").ViewportSize, boolean, boolean][]} */
const cases = [
  ["desktop-light", { width: 1440, height: 900 }, false, false],
  ["desktop-dark", { width: 1440, height: 900 }, true, false],
  ["mobile-light", { width: 390, height: 844 }, false, false],
  ["mobile-dark-reduced", { width: 375, height: 812 }, true, true],
  ["landscape", { width: 844, height: 390 }, false, false],
];
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true });
  for (const [name, viewport, dark, reduced] of cases.filter(([name]) => !process.env.T2_ENTRY_CASE || name === process.env.T2_ENTRY_CASE)) {
    const context = await browser.newContext({ viewport, reducedMotion: reduced ? "reduce" : "no-preference", recordVideo: { dir: output, size: viewport } });
    await context.route("**/*", route => {
      if (route.request().url().startsWith(origin)) return route.continue();
      report.externalRequests.push(route.request().url()); return route.abort();
    });
    const page = await context.newPage();
    page.on("pageerror", error => report.errors.push(error.message));
    await page.goto(`${origin}auth-entry?entry=/`);
    if (dark) await page.evaluate(() => document.documentElement.classList.add("dark"));
    const enter = page.getByRole("button", { name: "登录或注册", exact: true });
    await enter.click({ trial: true });
    await page.screenshot({ path: `${output}/${name}-title.png` });
    await page.mouse.click(10, 10); assert.equal(await page.locator(".t2-opening").getAttribute("data-face"), "front");
    await enter.click();
    const email = page.getByPlaceholder("you@example.com");
    await email.waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute("placeholder") === "you@example.com");
    await page.screenshot({ path: `${output}/${name}-login.png` });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(await page.locator(".t2-entry-start").isVisible(), false);
    if (reduced) assert.equal(await page.locator(".t2-entry-record").evaluate(el => getComputedStyle(el).transform), "none");
    await email.fill("first@synthetic.invalid");
    await page.getByRole("button", { name: "发送验证码", exact: true }).click();
    await page.waitForFunction(() => window.authScope.sends().length === 1);
    await page.evaluate(() => window.authScope.finish(0));
    await page.getByLabel("验证码输入").waitFor();
    await page.getByRole("button", { name: "注册新账号", exact: true }).click();
    await page.getByRole("heading", { name: "注册账号", exact: true }).waitFor();
    assert.equal(await email.inputValue(), "first@synthetic.invalid");
    await page.getByRole("button", { name: "发送验证码", exact: true }).click();
    await page.waitForFunction(() => window.authScope.sends().length === 2);
    assert.deepEqual(await page.evaluate(() => window.authScope.sends().map(({ purpose }) => purpose)), ["login", "register"]);
    await page.evaluate(() => window.authScope.finish(1));
    await page.getByRole("textbox", { name: "昵称", exact: true }).waitFor();
    await page.screenshot({ path: `${output}/${name}-register.png` });
    await page.getByRole("textbox", { name: "昵称", exact: true }).fill("测试用户");
    await page.getByLabel("验证码输入").fill("123456");
    await page.getByRole("button", { name: "确认注册", exact: true }).click();
    await page.waitForFunction(() => window.authScope.submissions().length === 1);
    if (viewport.width < 500) {
      await page.setViewportSize({ width: viewport.width, height: 420 });
      await page.waitForFunction(() => Math.abs(document.querySelector(".t2-opening").getBoundingClientRect().height - innerHeight) < 1);
      await page.getByRole("button", { name: "返回", exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${output}/${name}-short-viewport.png` });
      const rect = await page.getByRole("button", { name: "返回", exact: true }).boundingBox();
      assert.ok(rect.y >= 0 && rect.y + rect.height <= 421, JSON.stringify(rect)); // 滚动坐标按像素取整。
      await page.setViewportSize(viewport);
      await page.waitForFunction(() => Math.abs(document.querySelector(".t2-opening").getBoundingClientRect().height - innerHeight) < 1);
    }
    await page.keyboard.press("Escape"); await enter.waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "登录或注册");
    assert.equal(await enter.evaluate(el => el === document.activeElement), true);
    await enter.click(); await page.getByRole("button", { name: "返回", exact: true }).waitFor();
    await page.evaluate(() => window.authScope.finishAuth());
    assert.equal(await page.getByTestId("auth-destination").innerText(), "/roles");
    report.cases.push(`${name}: title, form, register, OTP, back focus, destination, viewport`);
    const video = page.video(); await context.close(); await video.saveAs(`${output}/${name}.webm`); await video.delete();
  }
  // /register 与 /login 直接到表单；已有登录态从标题页进入聊天。
  const page = await browser.newPage();
  await page.route("**/*", route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  await page.goto(`${origin}auth-entry?entry=/register`);
  await page.getByRole("heading", { name: "注册账号", exact: true }).waitFor();
  await page.getByPlaceholder("you@example.com").fill("direct@synthetic.invalid");
  await page.getByRole("button", { name: "发送验证码", exact: true }).click();
  await page.waitForFunction(() => window.authScope.sends().length === 1);
  assert.equal(await page.evaluate(() => window.authScope.sends()[0].purpose), "register");
  await page.goto(`${origin}auth-entry?entry=/login`); await page.getByPlaceholder("you@example.com").waitFor();
  await page.evaluate(() => window.authScope.finishAuth());
  await page.getByTestId("auth-destination").filter({ hasText: "/roles" }).waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await page.evaluate(() => window.authScope.navigationCommits()), [{ action: "REPLACE", path: "/roles" }]);
  await page.goto(`${origin}auth-entry?entry=/`); await page.getByRole("button", { name: "登录或注册", exact: true }).waitFor();
  await page.evaluate(() => window.authScope.finishAuth());
  await page.getByTestId("auth-destination").waitFor();
  assert.equal(await page.getByTestId("auth-destination").innerText(), "/chat");
  report.cases.push("direct login/register, one authenticated history replacement, signed-in cold start direct to chat");
  // Hold the destructive native read until the title page has unmounted.
  for (const switchAccount of [false, true]) {
    await page.goto(`${origin}auth-entry?entry=/&ceremony=1`);
    await page.waitForFunction(() => typeof window.authScope?.signInNative === "function");
    await page.evaluate(() => {
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: { invoke: async () => "android" },
        T2NativeBridge: {
          takePendingDeepLink: async () => null,
          takePendingNotification: () => new Promise(resolve => {
            window.addEventListener("fixture-notification-ready", () => resolve(JSON.stringify({
              scope: JSON.stringify(["https://synthetic.invalid", "fixture-account"]), roleId: 7, chapterId: 9,
              lineageId: "seed", roundKey: "late-reply",
            })), { once: true });
            document.body.dataset.pendingRead = "true";
          }),
        },
      });
      window.authScope.signInNative();
    });
    await page.waitForFunction(() => document.body.dataset.pendingRead === "true");
    await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.getByTestId("auth-destination").waitFor();
    await page.evaluate(async changeOwner => {
      if (changeOwner) window.authScope.changeOwner();
      window.dispatchEvent(new Event("fixture-notification-ready"));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, switchAccount);
    assert.equal(await page.getByTestId("auth-destination").getAttribute("data-notification-round"),
      switchAccount ? null : "late-reply");
  }
  report.cases.push("delayed native notification survives the title transition only for its original account");
  assert.deepEqual(report.errors, []); assert.deepEqual(report.externalRequests, []);
} finally {
  await browser?.close(); await server.close();
  await writeFile(`${output}/results.json`, JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
