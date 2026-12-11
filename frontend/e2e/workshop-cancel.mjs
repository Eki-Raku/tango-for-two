// Browser plugin not available：用既有Playwright运行完整WorkshopShell的离线受控响应。
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = process.env.T2_CANCEL_EVIDENCE_DIR || `${root}/output/playwright/workshop-cancel`;
await mkdir(output, { recursive: true });
const server = await createServer({ configFile: false, envDir: false, root, cacheDir: "output/playwright/.vite/workshop-cancel",
  optimizeDeps: { include: ["react", "react-dom/client", "react/jsx-runtime", "react-router", "radix-ui", "lucide-react", "zustand", "framer-motion"] },
  resolve: { dedupe: ["react", "react-dom"], alias: { "~": `${root}/app` } },
  server: { host: "127.0.0.1", port: 0 }, plugins: [tailwindcss(), {
    name: "controlled-workshop-cancel", configureServer(vite) {
      vite.middlewares.use("/t2-config.json", (_req, res) => {
        res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ backendPath: "https://synthetic.invalid" }));
      });
      vite.middlewares.use("/workshop-cancel-fixture", (_req, res) => {
        res.setHeader("Content-Type", "text/html");
        res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>工坊取消受控回执</title><div id="root"></div><script type="module" src="/e2e/workshop-cancel.fixture.tsx"></script></html>');
      });
    },
  }] });
let browser; let checks = 0;
const failures = [], pageErrors = [], consoleErrors = [], cases = [];
const raceOutcomes = /** @type {const} */ ({
  "race-running": "running", "race-succeeded": "succeeded", "race-failed": "failed",
  "race-cancelling": "cancelling", "race-cancelled": "cancelled",
});
const ordinaryOutcomes = /** @type {const} */ (["network", "error-envelope", "cancelling", "cancelled", "succeeded"]);
try {
  await server.listen(); browser = await chromium.launch({ headless: true,
    executablePath: process.env.T2_BROWSER_EXECUTABLE });
  const origin = server.resolvedUrls.local[0];
  const red = process.argv.includes("--red");
  const raceCases = /** @type {(keyof typeof raceOutcomes)[]} */ (Object.keys(raceOutcomes));
  const outcomes = red ? /** @type {const} */ (["network"]) : /** @type {const} */ ([...ordinaryOutcomes, "new-task", ...raceCases]);
  for (const mobile of red ? [false] : [false, true]) for (const state of outcomes) {
    const page = await browser.newPage({ viewport: mobile ? { width: 390, height: 844 } : { width: 1180, height: 900 }, isMobile: mobile, hasTouch: mobile, reducedMotion: "reduce" });
    page.setDefaultTimeout(6000);
    page.on("pageerror", error => pageErrors.push(error.message));
    page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
    page.on("response", response => { if (response.status() >= 400) consoleErrors.push(`${response.status()} ${new URL(response.url()).pathname}`); });
    await page.route("https://**", route => route.abort());
    const label = `${mobile ? "mobile" : "desktop"}-${state}`;
    try {
      await page.goto(`${origin}workshop-cancel-fixture`);
      assert.equal(await page.title(), "工坊取消受控回执");
      await page.getByRole("button", { name: "继续", exact: true }).click();
      await page.getByRole("heading", { name: "确认角色设定", exact: true }).waitFor();
      assert.equal(await page.locator("vite-error-overlay").count(), 0);
      const pager = page.getByRole("navigation", { name: "设定翻页" });
      for (const name of ["说话方式", "世界设定", "额外规则"]) {
        await pager.getByRole("button", { name, exact: true }).click();
      }
      if (state in raceOutcomes) await page.evaluate(value => window.workshopCancel.armRace(value), raceOutcomes[state]);
      await page.getByRole("button", { name: "重新生成额外规则", exact: true }).click();
      if (state.startsWith("race-")) await page.waitForFunction(() => window.workshopCancel.counts().polls > 0);
      await page.locator(".workshop-progress-cancel-button").click();
      await page.getByText(/已停止等待.*后台取消尚待确认/).waitFor();
      await page.locator(".workshop-progress-overlay").waitFor({ state: "detached" });
      const field = page.getByRole("textbox", { name: "额外规则", exact: true });
      assert.equal(await field.inputValue(), "手工保留规则");
      await field.fill("停止等待后的手工规则");
      if (state === "new-task") {
        await page.getByRole("button", { name: "重新生成额外规则", exact: true }).click();
        await page.evaluate(() => window.workshopCancel.settle("network"));
        await page.locator(".workshop-progress-overlay").waitFor();
        assert.equal(await page.getByText(/后台取消未确认/).count(), 0);
      } else {
        const outcome = ordinaryOutcomes.find(value => value === state);
        await page.evaluate(value => window.workshopCancel.settle(value), outcome ?? "network");
        const expected = state === "cancelling" ? /已请求后台取消/ : state === "cancelled" ? /任务已取消/ : state === "succeeded" ? /任务已结束/ : /后台取消未确认/;
        await page.getByText(expected).waitFor();
        assert.equal(await field.inputValue(), "停止等待后的手工规则");
        if (["network", "error-envelope"].includes(state)) {
          await page.getByRole("button", { name: "前往任务中心", exact: true }).click();
          await page.getByTestId("path").filter({ hasText: "/tasks" }).waitFor();
          assert.equal(await page.getByTestId("path").textContent(), "/tasks");
        }
      }
      const counts = await page.evaluate(() => window.workshopCancel.counts());
      assert.equal(counts.starts, state === "new-task" ? 2 : 1); assert.equal(counts.cancels, 1);
      await page.screenshot({ path: `${output}/${label}.png`, fullPage: true }); checks += 1; cases.push({ label, passed: true });
    } catch (error) { failures.push(`${label}: ${error.message}`); cases.push({ label, passed: false, error: error.message }); await page.screenshot({ path: `${output}/${label}-failed.png`, fullPage: true }); }
    finally { await page.close(); }
  }
  assert.deepEqual(failures, []); assert.deepEqual(pageErrors, []); assert.deepEqual(consoleErrors, []);
  console.log(JSON.stringify({ checks, viewports: ["1180x900", "390x844"], output, pageErrors, consoleErrors, externalWrites: 0 }));
} finally {
  await browser?.close(); await server.close();
  await writeFile(`${output}/receipt.json`, JSON.stringify({ checks, cases, failures, pageErrors, consoleErrors,
    modelCalls: 0, businessWrites: 0, isolatedFullWorkshopShell: true, ownBrowserServerClosed: true,
    deployedBusinessAcceptance: "unverified" }, null, 2) + "\n");
}
