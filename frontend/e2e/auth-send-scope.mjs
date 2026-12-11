// T2-TEST-LOGIN-RECOVERY：正常登录控件的受控等待/返回/目标归属验证，不发真实验证码。
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = `${root}/output/playwright/auth-send-scope/${process.env.T2_AUTH_TEST_RUN || "current"}`;
await mkdir(output, { recursive: true });
const server = await createServer({ root, configFile: false, envDir: false, cacheDir: "output/playwright/.vite/auth-send-scope",
  optimizeDeps: { include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react-router", "radix-ui", "lucide-react", "zustand", "framer-motion"] },
  resolve: { dedupe: ["react", "react-dom"], alias: { "~": `${root}/app` } },
  server: { host: "127.0.0.1", port: 0 }, plugins: [tailwindcss(), { name: "auth-send-scope",
    configureServer(vite) {
      vite.middlewares.use("/t2-config.json", (_req, res) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ backendPath: "https://synthetic.invalid" })); });
      vite.middlewares.use("/auth-scope", (_req, res) => { res.setHeader("Content-Type", "text/html"); res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>合成登录等待</title><div id="root"></div><script type="module" src="/e2e/auth-send-scope.fixture.tsx"></script></html>'); });
    },
  }] });
const report = { cases: [], errors: [], externalRequests: 0, realCodeSends: 0, realLogins: 0, closed: false };
const email = page => page.getByPlaceholder("you@example.com");
const send = page => page.getByRole("button", { name: "发送验证码", exact: true });
const sent = page => page.getByText(/^验证码请求已受理，请查收 /);
const start = async (page, target = "a@synthetic.invalid") => { await email(page).fill(target); await send(page).click(); };
const finish = (page, index = 0, code, cooldown) => page.evaluate(([i, c, n]) => window.authScope.finish(i, c, n), [index, code, cooldown]);
const waitSends = (page, count) => page.waitForFunction(n => window.authScope.sends().length === n, count);
let browser;
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {}) });
  /** @type {[string, (page: import("playwright").Page) => Promise<void>][]} */
  const cases = [
    ["current-send-error-can-retry", async page => {
      await start(page); await waitSends(page, 1); await finish(page, 0, "COMMON-9004");
      await page.getByText("合成发码失败", { exact: true }).waitFor();
      assert.deepEqual(await page.evaluate(() => window.authScope.state()), { status: "anonymous", error: null });
      assert.equal(await send(page).isEnabled(), true);
      await send(page).click(); await waitSends(page, 2); await finish(page, 1);
      await sent(page).waitFor(); assert.equal(await page.getByText("合成发码失败", { exact: true }).count(), 0);
    }],
    ["pending-target-change-can-send", async page => {
      await start(page); await waitSends(page, 1); await email(page).fill("b@synthetic.invalid");
      assert.equal(await send(page).isEnabled(), true);
      await send(page).click(); await waitSends(page, 2); await finish(page, 1);
      await page.getByText("验证码请求已受理，请查收 b@synthetic.invalid", { exact: true }).waitFor();
      await finish(page, 0, "AUTH-1011"); await page.waitForTimeout(50);
      assert.equal((await page.evaluate(() => window.authScope.sends())).length, 2);
      assert.deepEqual(await page.evaluate(() => window.authScope.state()), { status: "anonymous", error: null });
      await page.getByText("验证码请求已受理，请查收 b@synthetic.invalid", { exact: true }).waitFor();
    }],
    ["old-send-keeps-login-busy", async page => {
      await start(page); await waitSends(page, 1); await page.keyboard.press("Escape");
      await page.evaluate(() => window.authScope.beginLogin());
      await page.waitForFunction(() => window.authScope.loginCount() === 1);
      assert.equal((await page.evaluate(() => window.authScope.state())).status, "loading");
      await finish(page); await page.waitForTimeout(50);
      assert.deepEqual(await page.evaluate(() => window.authScope.state()), { status: "loading", error: null });
      await page.evaluate(() => window.authScope.finishLogin());
      await page.waitForFunction(() => window.authScope.state().error?.message === "当前登录失败");
    }],
    ["old-send-keeps-current-login-error", async page => {
      await start(page); await waitSends(page, 1); await page.keyboard.press("Escape");
      await page.evaluate(() => window.authScope.beginLogin());
      await page.waitForFunction(() => window.authScope.loginCount() === 1);
      await page.evaluate(() => window.authScope.finishLogin());
      await page.waitForFunction(() => window.authScope.state().error?.message === "当前登录失败");
      const current = await page.evaluate(() => window.authScope.state());
      await finish(page, 0, "AUTH-1011"); await page.waitForTimeout(50);
      assert.deepEqual(await page.evaluate(() => window.authScope.state()), current);
      assert.equal((await page.evaluate(() => window.authScope.sends())).length, 1);
    }],
    ["unmounted-send-keeps-hydration-busy", async page => {
      await start(page); await waitSends(page, 1); await page.evaluate(() => window.authScope.remount());
      await page.locator('[data-test-generation="1"]').waitFor();
      await page.evaluate(() => window.authScope.beginHydration());
      await finish(page, 0, "AUTH-1011"); await page.waitForTimeout(50);
      assert.deepEqual(await page.evaluate(() => window.authScope.state()), { status: "hydrating", error: null });
      assert.equal((await page.evaluate(() => window.authScope.sends())).length, 1);
      assert.equal(await sent(page).count(), 0);
    }],
    ["target-change", async page => {
      await start(page); await email(page).fill("b@synthetic.invalid"); await finish(page);
      await page.waitForTimeout(50);
      assert.equal(await sent(page).count(), 0);
      assert.equal(await email(page).inputValue(), "b@synthetic.invalid");
      await send(page).click(); await waitSends(page, 2); await finish(page, 1);
      await page.getByText("验证码请求已受理，请查收 b@synthetic.invalid", { exact: true }).waitFor();
      assert.equal((await page.evaluate(() => window.authScope.sends()))[1].target, "b@synthetic.invalid");
      await page.getByLabel("验证码输入").fill("123456");
      await page.waitForFunction(() => window.authScope.submissions().length === 1);
      assert.equal((await page.evaluate(() => window.authScope.submissions()))[0].target, "b@synthetic.invalid");
    }],
    ["channel-change-stale-register", async page => {
      await start(page); await page.getByRole("button", { name: "手机", exact: true }).click();
      await page.getByPlaceholder("+8613800138000").fill("+8613800138000"); await finish(page, 0, "AUTH-1011");
      await page.waitForTimeout(50); assert.equal((await page.evaluate(() => window.authScope.sends())).length, 1);
      assert.equal(await sent(page).count(), 0); assert.equal(await page.getByText("合成发码失败", { exact: true }).count(), 0);
    }],
    ["target-ABA-and-cooldown", async page => {
      await start(page); await email(page).fill("b@synthetic.invalid"); await email(page).fill("a@synthetic.invalid"); await finish(page);
      await page.waitForTimeout(50); assert.equal(await sent(page).count(), 0);
      assert.equal(await page.getByRole("button", { name: /发送验证码（\d+s）/ }).isEnabled(), false);
    }],
    ["escape-reopen", async page => {
      await start(page); await page.keyboard.press("Escape"); await finish(page); await page.getByRole("button", { name: "登录或注册", exact: true }).click();
      await email(page).waitFor(); assert.equal(await sent(page).count(), 0);
      assert.equal(await page.getByRole("button", { name: /发送验证码（\d+s）/ }).isEnabled(), false);
      await page.getByRole("button", { name: "已有验证码，继续验证", exact: true }).click();
      await page.getByText("验证码请求已受理，请查收 a@synthetic.invalid", { exact: true }).waitFor();
      await page.getByLabel("验证码输入").fill("123"); await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "登录或注册", exact: true }).click();
      assert.equal(await page.getByLabel("验证码输入").inputValue(), "");
      assert.equal((await page.evaluate(() => window.authScope.sends())).length, 1);
    }],
    ["back-during-resend", async page => {
      await start(page); await finish(page, 0, undefined, 1); await page.getByRole("button", { name: "重新发送验证码", exact: true }).waitFor();
      await page.getByRole("button", { name: "重新发送验证码", exact: true }).click(); await waitSends(page, 2);
      await page.getByRole("button", { name: "更换邮箱或手机号", exact: true }).click(); await email(page).fill("b@synthetic.invalid"); await finish(page, 1);
      await page.waitForTimeout(50); assert.equal(await sent(page).count(), 0); assert.equal(await email(page).inputValue(), "b@synthetic.invalid");
    }],
    ["owner-and-unmount", async page => {
      await start(page); await page.evaluate(() => window.authScope.changeOwner()); await finish(page, 0, "AUTH-1011");
      await page.waitForTimeout(50); assert.equal((await page.evaluate(() => window.authScope.sends())).length, 1); assert.equal(await sent(page).count(), 0);
      await page.evaluate(() => window.authScope.remount()); await page.locator('[data-test-generation="1"]').waitFor(); await start(page, "b@synthetic.invalid");
      await page.evaluate(() => window.authScope.remount()); await page.locator('[data-test-generation="2"]').waitFor(); await finish(page, 1, "AUTH-1011");
      await page.waitForTimeout(50); assert.equal((await page.evaluate(() => window.authScope.sends())).length, 2); assert.equal(await sent(page).count(), 0);
    }],
    ["current-register-fallback", async page => {
      await start(page); await finish(page, 0, "AUTH-1011"); await waitSends(page, 2);
      assert.deepEqual((await page.evaluate(() => window.authScope.sends()))[1], { target: "a@synthetic.invalid", channel: "email", purpose: "register" });
      await finish(page, 1); await page.getByRole("textbox", { name: "昵称", exact: true }).waitFor();
      await page.getByText("验证码请求已受理，请查收 a@synthetic.invalid", { exact: true }).waitFor();
    }],
    ["pending-login-keeps-registration-step-and-cooldown", async page => {
      await start(page); await waitSends(page, 1);
      await page.getByRole("button", { name: "注册新账号", exact: true }).click();
      await send(page).click(); await waitSends(page, 2);
      await finish(page, 0);
      assert.equal(await sent(page).count(), 0);
      await finish(page, 1);
      await page.getByRole("textbox", { name: "昵称", exact: true }).waitFor();
      await page.getByRole("button", { name: "使用已有账号登录", exact: true }).click();
      await page.getByRole("button", { name: "已有验证码，继续验证", exact: true }).click();
      await page.getByLabel("验证码输入").waitFor();
      assert.equal(await page.getByRole("textbox", { name: "昵称", exact: true }).count(), 0);
      assert.deepEqual((await page.evaluate(() => window.authScope.sends())).map(({ purpose }) => purpose), ["login", "register"]);
    }],
    ["older-success-keeps-newer-cooldown", async page => {
      await start(page); await email(page).fill("b@synthetic.invalid"); await email(page).fill("a@synthetic.invalid");
      await send(page).click(); await waitSends(page, 2); await finish(page, 1);
      await sent(page).waitFor(); await finish(page, 0, undefined, 1); await page.waitForTimeout(1200);
      assert.equal(await page.getByRole("button", { name: /重新发送（\d+s）/ }).isEnabled(), false);
    }],
    ["duplicate-and-refresh", async page => {
      await email(page).fill("a@synthetic.invalid");
      await page.evaluate(() => { const button = [...document.querySelectorAll("button")].find(node => node.textContent === "发送验证码"); button.click(); button.click(); });
      await waitSends(page, 1); await page.reload(); await email(page).waitFor();
      assert.equal(await email(page).inputValue(), ""); assert.equal(await sent(page).count(), 0);
      assert.deepEqual(await page.evaluate(() => window.authScope.submissions()), []);
    }],
  ];
  for (const mobile of [false, true]) {
    for (const [name, exercise] of cases) {
      if (process.env.T2_AUTH_TEST_CASE && process.env.T2_AUTH_TEST_CASE !== name) continue;
      const page = await browser.newPage({ viewport: mobile ? { width: 390, height: 844 } : { width: 1180, height: 900 }, reducedMotion: "reduce", isMobile: mobile, hasTouch: mobile });
      page.setDefaultTimeout(5000);
      page.on("pageerror", error => report.errors.push(error.message));
      page.on("console", message => { if (message.type() === "error") report.errors.push(message.text()); });
      await page.route("**/*", route => { if (!route.request().url().startsWith(origin)) { report.externalRequests++; return route.abort(); } return route.continue(); });
      try {
        await page.goto(`${origin}auth-scope`); await email(page).waitFor(); await exercise(page);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        await page.screenshot({ path: `${output}/${mobile ? "mobile" : "desktop"}-${name}.png` });
        report.cases.push({ mobile, name, passed: true });
      } catch (error) { report.cases.push({ mobile, name, passed: false, error: error.message }); }
      finally { await page.close(); }
    }
  }
} finally {
  if (browser) await browser.close(); await server.close(); report.closed = true;
  await writeFile(`${output}/receipt.json`, JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
assert.equal(report.cases.filter(item => !item.passed).length, 0);
assert.deepEqual(report.errors, []); assert.equal(report.externalRequests, 0);
