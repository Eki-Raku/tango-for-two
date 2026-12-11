import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = process.env.T2_BUDGET_RECOVERY_OUTPUT || resolve(root, "output/playwright/workshop-budget-recovery");
await mkdir(output, { recursive: true });
const server = await createServer({ configFile: false, envDir: false, root, cacheDir: resolve(output, "vite-cache"),
  optimizeDeps: { include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react-router", "radix-ui", "lucide-react", "zustand", "framer-motion"] },
  resolve: { dedupe: ["react", "react-dom"], alias: { "~": `${root}/app` } },
  server: { host: "127.0.0.1", port: 0 }, plugins: [tailwindcss(), {
    name: "synthetic-budget-recovery", configureServer(vite) {
      vite.middlewares.use("/t2-config.json", (_request, response) => {
        response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ backendPath: "https://synthetic.invalid" }));
      });
      vite.middlewares.use("/budget-recovery-fixture", (_request, response) => {
        response.setHeader("Content-Type", "text/html");
        response.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>工坊预算恢复隔离回归</title><div id="root"></div><script type="module" src="/e2e/workshop-budget-recovery.fixture.tsx"></script></html>');
      });
    },
  }] });
let browser;
const errors = [], cases = [];
try {
  await server.listen();
  const systemChrome = "C:/Program Files/Google/Chrome/Application/chrome.exe";
  const executablePath = process.env.T2_BROWSER_EXECUTABLE || (existsSync(systemChrome) ? systemChrome : undefined);
  browser = await chromium.launch({ headless: true, executablePath });
  for (const width of [1180, 390]) for (const scenario of ["async", "without-status", "restored"]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(10000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (["error", "warning"].includes(message.type())) errors.push(message.text()); });
    await page.route("https://**", route => route.abort());
    try {
      await page.goto(`${server.resolvedUrls.local[0]}budget-recovery-fixture?case=${scenario}`);
      assert.equal(await page.title(), "工坊预算恢复隔离回归");
      if (scenario !== "restored") {
        await page.getByPlaceholder("输入角色名字").fill("合成角色");
        await page.getByPlaceholder("输入作品名称").fill("合成作品");
        await page.getByRole("button", { name: "生成角色设定", exact: true }).click();
      }
      const message = "账号可用Credits不足以预留本次请求，请在设置中查看本周期额度";
      await page.getByText(message, { exact: true }).waitFor();
      assert.equal(await page.getByText(/调整预算/).count(), 0);
      assert.equal(await page.getByPlaceholder("输入角色名字").inputValue(), "合成角色");
      assert.equal(await page.getByPlaceholder("输入作品名称").inputValue(), "合成作品");
      if (scenario === "restored") assert.equal(await page.evaluate(() => window.budgetRecoveryFixture.requests().length), 0);
      await page.screenshot({ path: resolve(output, `budget-${scenario}-${width}.png`), fullPage: true });
      await page.getByRole("button", { name: "生成角色设定", exact: true }).click();
      await page.getByRole("heading", { name: "确认角色设定", exact: true }).waitFor();
      assert.equal(await page.getByRole("textbox", { name: "背景故事", exact: true }).inputValue(), "合成背景");
      assert.equal(await page.getByText(message, { exact: true }).count(), 0);
      assert.equal(await page.evaluate(() => window.budgetRecoveryFixture.requests().length), scenario === "restored" ? 1 : 2);
      assert.equal(await page.locator("vite-error-overlay").count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      cases.push({ width, scenario, guidance: true, originalInputRetained: true, explicitRetrySucceeded: true });
    } finally { await page.close(); }
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ browser: "Browser plugin not available; regular Playwright", cases, errors, externalModelCalls: 0 }));
} finally {
  await browser?.close(); await server.close();
  await writeFile(resolve(output, "receipt.json"), JSON.stringify({ cases, errors,
    externalModelCalls: 0, realBudgetConsumed: 0, ownBrowserServerClosed: true,
    deployedBusinessAcceptance: "unverified" }, null, 2) + "\n");
}
