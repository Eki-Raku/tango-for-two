// Browser plugin not available；使用既有 Playwright 和独立系统 Chrome。
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = process.env.T2_WORKSHOP_SEARCH_OUTPUT || resolve(root, "output/playwright/workshop-search-recovery");
await mkdir(output, { recursive: true });
const receipt = { mode: "controlled HTTP boundary; full WorkshopShell; no real generation",
  browser: "Browser plugin not available; regular Playwright", cases: [], errors: [], diagnostics: [], failedResources: [], cleanup: {} };
const server = await createServer({ configFile: false, envDir: false, root, cacheDir: resolve(output, ".vite"),
  optimizeDeps: { include: ["react", "react-dom/client", "react/jsx-runtime", "react-router", "radix-ui", "lucide-react", "zustand", "framer-motion"] },
  resolve: { dedupe: ["react", "react-dom"], alias: { "~": `${root}/app` } },
  server: { host: "127.0.0.1", port: 0 },
  plugins: [tailwindcss(), { name: "workshop-search-recovery", configureServer(vite) {
    vite.middlewares.use("/t2-config.json", (_request, response) => {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ backendPath: "https://synthetic.invalid" }));
    });
    vite.middlewares.use("/workshop-search-recovery", (_request, response) => {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>工坊检索恢复技术回归</title><div id="root"></div><script type="module" src="/e2e/workshop-search-recovery.fixture.tsx"></script></html>');
    });
  } }] });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  for (const width of [1440, 390]) for (const scenario of ["incomplete", "transport", "response", "budget"]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(12000);
    page.on("pageerror", error => receipt.errors.push(error.message));
    page.on("response", response => {
      if (response.status() >= 400) receipt.failedResources.push({ scenario, path: new URL(response.url()).pathname, status: response.status() });
    });
    page.on("console", message => {
      if (["error", "warning"].includes(message.type())) receipt.diagnostics.push({ scenario, type: message.type(), text: message.text() });
    });
    await page.route(/^https?:\/\//, route => new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort());
    try {
      await page.goto(`${server.resolvedUrls.local[0]}workshop-search-recovery?case=${scenario}`);
      await page.getByRole("heading", { name: "你想和谁对话？", exact: true }).waitFor();
      assert.equal(await page.title(), "工坊检索恢复技术回归");
      await page.getByPlaceholder("输入角色名字").fill("合成角色");
      await page.getByPlaceholder("输入作品名称").fill("合成作品");
      await page.getByRole("button", { name: "生成角色设定", exact: true }).click();
      const guidance = scenario === "incomplete" ? /本次联网检索未完成/ : scenario === "budget" ? /账号可用Credits不足以预留本次请求/ : /任务.*避免重复生成/;
      await page.getByText(guidance).waitFor();
      assert.equal(await page.getByPlaceholder("输入角色名字").inputValue(), "合成角色");
      assert.equal(await page.getByPlaceholder("输入作品名称").inputValue(), "合成作品");
      const skip = page.getByRole("button", { name: "跳过检索继续", exact: true });
      assert.equal(await skip.count(), scenario === "incomplete" ? 1 : 0);
      assert.equal(await page.evaluate(() => window.searchRecoveryFixture.starts().length), 1);
      assert.equal(await page.locator("vite-error-overlay").count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.screenshot({ path: resolve(output, `${scenario}-${width}-failure.png`), fullPage: true });
      await (scenario === "incomplete" ? skip : page.getByRole("button", { name: "生成角色设定", exact: true })).click();
      await page.getByRole("heading", { name: "确认角色设定", exact: true }).waitFor();
      assert.equal(await page.getByRole("textbox", { name: "背景故事", exact: true }).inputValue(), "合成背景");
      const requests = await page.evaluate(() => window.searchRecoveryFixture.starts());
      assert.equal(requests.length, 2);
      assert.equal(requests[1].skip_search, scenario === "incomplete");
      assert.deepEqual(requests.map(request => [request.name, request.source_work, request.immersion]),
        [["合成角色", "合成作品", true], ["合成角色", "合成作品", true]]);
      await page.screenshot({ path: resolve(output, `${scenario}-${width}-recovered.png`), fullPage: true });
      receipt.cases.push({ width, scenario, inputRetained: true, noAutomaticRetry: true, explicitRecovery: true });
    } finally { await page.close(); }
  }
  assert.deepEqual(receipt.errors, []);
  assert.deepEqual(receipt.failedResources, []);
  assert.ok(receipt.diagnostics.every(item => item.type === "warning" && item.text.startsWith("[t2-api] workshop request failed")));
  console.log(JSON.stringify({ passed: receipt.cases.length, errors: receipt.errors.length, expectedDiagnostics: receipt.diagnostics.length }));
} finally {
  if (browser) await browser.close();
  await server.close();
  receipt.cleanup = { browserClosed: true, serverClosed: true };
  await writeFile(resolve(output, "receipt.json"), JSON.stringify(receipt, null, 2));
}
