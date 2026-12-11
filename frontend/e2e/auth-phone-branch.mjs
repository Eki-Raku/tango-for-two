// T2-TEST-LOGIN-PHONE：手机号登录/注册分支与验证码边界。全程走合成 fixture，不发送真实验证码。
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = `${root}/output/playwright/auth-phone-branch/${process.env.T2_AUTH_TEST_RUN || "current"}`;
await mkdir(output, { recursive: true });
const server = await createServer({ root, configFile: false, envDir: false, cacheDir: "output/playwright/.vite/auth-phone-branch",
  optimizeDeps: { include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react-router", "radix-ui", "lucide-react", "zustand", "framer-motion"] },
  resolve: { dedupe: ["react", "react-dom"], alias: { "~": `${root}/app` } },
  server: { host: "127.0.0.1", port: 0 }, plugins: [tailwindcss(), { name: "auth-phone-branch",
    configureServer(vite) {
      vite.middlewares.use("/t2-config.json", (_req, res) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ backendPath: "https://synthetic.invalid" })); });
      vite.middlewares.use("/auth-phone", (_req, res) => { res.setHeader("Content-Type", "text/html"); res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>合成手机登录</title><div id="root"></div><script type="module" src="/e2e/auth-send-scope.fixture.tsx"></script></html>'); });
    },
  }] });
const report = { mode: "real envelope/form/hook/store; synthetic in-memory API only", cases: [], errors: [],
  externalRequests: 0, realCodeSends: 0, realLogins: 0,
  limitations: ["未取得真实手机号与短信发送授权：本卡不发送任何真实验证码，真机收码链路记为未验。", "手机号注册当前由产品以 AUTH-1012 拦截，只验证到该边界为止。"],
  closed: false };
const PHONE = "+8613800138000";
const phone = page => page.getByPlaceholder("+8613800138000");
const email = page => page.getByPlaceholder("you@example.com");
const send = page => page.getByRole("button", { name: "发送验证码", exact: true });
const toPhone = page => page.getByRole("button", { name: "手机", exact: true }).click();
const start = async (page, target = PHONE) => { await toPhone(page); await phone(page).fill(target); await send(page).click(); };
const finish = (page, index = 0, code, cooldown) => page.evaluate(([i, c, n]) => window.authScope.finish(i, c, n), [index, code, cooldown]);
const waitSends = (page, count) => page.waitForFunction(n => window.authScope.sends().length === n, count);
const sends = page => page.evaluate(() => window.authScope.sends());
const submissions = page => page.evaluate(() => window.authScope.submissions());
let browser;
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {}) });
  /** @type {[string, (page: import("playwright").Page) => Promise<void>][]} */
  const cases = [
    ["phone-channel-switch-clears-target", async page => {
      await email(page).fill("a@synthetic.invalid");
      await toPhone(page);
      assert.equal(await phone(page).inputValue(), "");
      assert.equal(await phone(page).getAttribute("type"), "tel");
      assert.equal(await phone(page).getAttribute("inputmode"), "tel");
      await page.getByRole("button", { name: "邮箱", exact: true }).click();
      assert.equal(await email(page).inputValue(), "");
      assert.equal(await email(page).getAttribute("type"), "email");
    }],
    ["phone-send-uses-sms-login-purpose", async page => {
      await start(page); await waitSends(page, 1);
      assert.deepEqual((await sends(page))[0], { target: PHONE, channel: "sms", purpose: "login" });
      await finish(page);
      await page.getByText(`验证码请求已受理，请查收 ${PHONE}`, { exact: true }).waitFor();
      await page.getByLabel("验证码输入").waitFor();
      assert.equal(await page.getByRole("textbox", { name: "昵称", exact: true }).count(), 0);
    }],
    ["phone-register-fallback-on-1011", async page => {
      await start(page); await waitSends(page, 1);
      await finish(page, 0, "AUTH-1011"); await waitSends(page, 2);
      assert.deepEqual((await sends(page))[1], { target: PHONE, channel: "sms", purpose: "register" });
      await finish(page, 1);
      await page.getByRole("textbox", { name: "昵称", exact: true }).waitFor();
      await page.getByText(`验证码请求已受理，请查收 ${PHONE}`, { exact: true }).waitFor();
    }],
    ["phone-register-unavailable-1012", async page => {
      await start(page); await waitSends(page, 1);
      await finish(page, 0, "AUTH-1011"); await waitSends(page, 2);
      await finish(page, 1, "AUTH-1012");
      await page.getByText("手机号注册即将开放，请先用邮箱", { exact: true }).waitFor();
      assert.equal(await page.getByLabel("验证码输入").count(), 0);
      assert.equal(await sends(page).then(list => list.length), 2);
    }],
    ["phone-code-length-boundary", async page => {
      await start(page); await waitSends(page, 1); await finish(page);
      await page.getByLabel("验证码输入").fill("12345");
      await page.waitForTimeout(200);
      assert.deepEqual(await submissions(page), []);
      await page.getByLabel("验证码输入").fill("123456");
      await page.waitForFunction(() => window.authScope.submissions().length === 1);
      const submission = (await submissions(page))[0];
      assert.equal(submission.channel, "sms");
      assert.equal(submission.target, PHONE);
      assert.equal(submission.code, "123456");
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
        await page.goto(`${origin}auth-phone`); await email(page).waitFor(); await exercise(page);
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
assert.equal(report.realCodeSends, 0); assert.equal(report.realLogins, 0);
