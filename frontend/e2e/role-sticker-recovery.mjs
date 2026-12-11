// Browser plugin unavailable：使用现有 Playwright 与系统 Chrome 验证真实组件。
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = process.env.T2_STICKER_EVIDENCE_DIR || `${root}/output/playwright/role-sticker-recovery`;
await mkdir(output, { recursive: true });
const server = await createServer({ configFile: false, envDir: false, root, cacheDir: "output/playwright/.vite/role-sticker-recovery",
  optimizeDeps: { include: ["react", "react-dom/client", "react/jsx-runtime", "react-router", "radix-ui", "lucide-react", "zustand"] },
  resolve: { dedupe: ["react", "react-dom"], alias: { "~": `${root}/app` } },
  server: { host: "127.0.0.1", port: 0 }, plugins: [tailwindcss(), {
    name: "controlled-role-stickers", configureServer(vite) {
      vite.middlewares.use("/role-sticker-fixture", (_req, res) => {
        res.setHeader("Content-Type", "text/html");
        res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>表情包读取恢复</title><div id="root"></div><script type="module" src="/e2e/role-sticker-recovery.fixture.tsx"></script></html>');
      });
    },
  }] });
let browser, checks = 0;
const failures = [], pageErrors = [], consoleErrors = [];
try {
  await server.listen(); browser = await chromium.launch({ headless: true,
    channel: process.env.T2_BROWSER_EXECUTABLE ? undefined : "chrome", executablePath: process.env.T2_BROWSER_EXECUTABLE });
  const origin = server.resolvedUrls.local[0];
  const red = process.argv.includes("--red");
  for (const mobile of red ? [false] : [false, true]) for (const scenario of process.env.T2_STICKER_SCENARIO ? [process.env.T2_STICKER_SCENARIO] : red ? ["read-failure", "upload-read-failure"] : ["read-failure", "upload-read-failure", "empty", "manage", "limit", "scope", "scope-aba", "read-only"]) {
    const page = await browser.newPage({ viewport: mobile ? { width: 390, height: 844 } : { width: 1180, height: 900 }, isMobile: mobile, hasTouch: mobile });
    page.setDefaultTimeout(5000);
    page.on("pageerror", error => pageErrors.push(error.message));
    page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
    page.on("response", response => { if (response.status() >= 400) consoleErrors.push(`${response.status()} ${response.url()}`); });
    await page.route("https://**", route => route.abort());
    await page.route("**/t2-config.json", route => route.fulfill({ contentType: "application/json", body: JSON.stringify({ backendPath: "https://synthetic.invalid" }) }));
    await page.route("**/synthetic-sticker.svg", route => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#f4b47c"/><circle cx="40" cy="35" r="20" fill="#513428"/></svg>' }));
    const label = `${mobile ? "mobile" : "desktop"}-${scenario}`;
    try {
      await page.goto(`${origin}role-sticker-fixture?scenario=${scenario}`);
      await page.getByRole("heading", { name: "角色表情包", exact: true }).waitFor();
      const upload = page.getByRole("button", { name: "上传角色表情包", exact: true });
      const retry = page.getByRole("button", { name: "重试", exact: true });
      const count = page.locator("section[aria-labelledby='role-stickers-title']");
      if (scenario === "read-only") {
        await page.getByAltText("角色1表情1").waitFor();
        assert.equal(await upload.count(), 0);
        assert.equal(await page.getByRole("button", {name:/向前移动|向后移动|删除 /}).count(), 0);
        await page.getByRole("button", {name:"切换管理权限",exact:true}).click();
        assert.ok(await upload.isEnabled());
        assert.ok(await page.getByRole("button", {name:"删除 角色1表情1",exact:true}).isEnabled());
        await page.getByRole("button", {name:"切换管理权限",exact:true}).click();
        await upload.waitFor({state:"hidden"});
        assert.deepEqual(await page.evaluate(() => window.stickerRecovery.counts()), {reads:1,uploads:0,reorders:0,deletes:0});
      } else if (scenario === "read-failure") {
        await page.getByRole("alert").waitFor();
        assert.ok((await count.textContent()).includes("数量未读取"));
        assert.ok(!(await count.textContent()).includes("0/48"));
        assert.ok(await upload.isDisabled());
        await page.screenshot({ path: `${output}/${label}-notice.png`, fullPage: true });
        await retry.click(); await page.getByAltText("角色1表情1").waitFor();
        assert.ok((await count.textContent()).includes("2/48")); assert.ok(await upload.isEnabled());
        assert.equal((await page.evaluate(() => window.stickerRecovery.counts())).reads, 2);
      } else if (scenario === "upload-read-failure") {
        await page.getByAltText("角色1表情1").waitFor();
        const chooser = page.waitForEvent("filechooser"); await upload.click();
        await (await chooser).setFiles({ name: "synthetic.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==", "base64") });
        await page.getByRole("alert").filter({ hasText: /已保存.*列表.*未更新/ }).waitFor();
        assert.ok(!(await page.getByTestId("toasts").textContent()).includes("上传失败"));
        assert.ok((await count.textContent()).includes("2/48 · 上次读取")); assert.ok(await upload.isDisabled());
        await page.screenshot({ path: `${output}/${label}-notice.png`, fullPage: true });
        await retry.click(); await page.getByAltText("角色1表情3").waitFor(); assert.ok(await upload.isEnabled());
        assert.equal((await page.evaluate(() => window.stickerRecovery.counts())).uploads, 1);
      } else if (scenario === "empty") {
        await page.getByText("暂无表情包", { exact: true }).waitFor();
        assert.ok((await count.textContent()).includes("0/48"));
        assert.ok(await upload.isEnabled());
      } else if (scenario === "manage") {
        await page.getByAltText("角色1表情2").waitFor();
        const move = page.getByRole("button", { name: "向前移动 角色1表情2", exact: true });
        await move.focus(); await move.click();
        await page.getByTestId("toasts").filter({ hasText: "表情包顺序已保存" }).waitFor();
        await page.waitForFunction(() => document.querySelector("article img")?.getAttribute("alt") === "角色1表情2");
        const remove = page.getByRole("button", { name: "删除 角色1表情1", exact: true });
        await remove.focus(); await remove.click();
        await page.getByRole("dialog", { name: "删除表情？" }).getByRole("button", { name: "删除", exact: true }).click();
        await page.getByTestId("toasts").filter({ hasText: "表情包已删除" }).waitFor();
        await page.waitForFunction(() => document.querySelectorAll("article").length === 1);
        assert.equal(await page.getByAltText("角色1表情1").count(), 0);
        assert.deepEqual(await page.evaluate(() => window.stickerRecovery.counts()), { reads: 1, uploads: 0, reorders: 1, deletes: 1 });
        await page.reload(); await page.getByAltText("角色1表情2").waitFor();
        assert.equal(await page.locator("article").count(), 1); assert.equal(await page.getByAltText("角色1表情1").count(), 0);
      } else if (scenario === "limit") {
        await page.waitForFunction(() => document.querySelectorAll("article").length === 48);
        assert.ok(await upload.isDisabled()); assert.ok((await count.textContent()).includes("48/48"));
      } else if (scenario === "scope" || scenario === "scope-aba") {
        await page.getByRole("button", { name: "切换角色" }).click(); await page.getByAltText("角色2表情20").waitFor();
        if (scenario === "scope-aba") {
          await page.getByRole("button", { name: "切换角色" }).click(); await page.getByAltText("角色1表情1").waitFor();
        }
        await page.evaluate(() => window.stickerRecovery.finishRead());
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await page.getByAltText("角色1表情99").count(), 0);
        if (scenario === "scope") {
          assert.equal(await page.getByAltText("角色1表情1").count(), 0);
          await page.getByAltText("角色2表情20").waitFor();
        } else await page.getByAltText("角色1表情1").waitFor();
      }
      if (await page.locator("article").count()) await page.waitForFunction(() => {
        const image = document.querySelector("article img");
        return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0;
      });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: `${output}/${label}.png`, fullPage: true }); checks += 1;
    } catch (error) { failures.push(`${label}: ${error.message}`); await page.screenshot({ path: `${output}/${label}-failed.png`, fullPage: true }); }
    finally { await page.close(); }
  }
  const receipt = { checks, failures, pageErrors, consoleErrors, viewports: ["1180x900", "390x844"], externalWrites: 0 };
  await writeFile(`${output}/receipt.json`, JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify(receipt));
  assert.deepEqual(failures, []); assert.deepEqual(pageErrors, []); assert.deepEqual(consoleErrors, []);
} finally { await browser?.close(); await server.close(); }
