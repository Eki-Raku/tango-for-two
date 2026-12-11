// Browser plugin not available；既有 Playwright + 系统 Chrome 验证完整 WorkshopShell。
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { createServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = process.env.T2_WORKSHOP_BOUNDARIES_OUTPUT || resolve(root, "output/playwright/workshop-boundaries");
await mkdir(output, { recursive: true });
const colors = [[220, 40, 40], [30, 160, 70], [40, 80, 220], [180, 70, 190]];
function png(color) {
  function chunk(kind, data) {
    const name = Buffer.from(kind), input = Buffer.concat([name, data]); let crc = 0xffffffff;
    for (const byte of input) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
    const length = Buffer.alloc(4), checksum = Buffer.alloc(4); length.writeUInt32BE(data.length); checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([length, input, checksum]);
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(32, 0); header.writeUInt32BE(32, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.concat(Array.from({ length: 32 }, () => Buffer.from([0, ...Array.from({ length: 32 }, () => color).flat()])));
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
const images = colors.map(png);
const receipt = { mode: "synthetic local technical coverage; deployed business acceptance remains with Dot",
  browser: "Browser plugin not available; regular Playwright", cases: [], errors: [], externalRequests: [],
  realModelCalls: 0, realUploads: 0, realRoleWrites: 0, cleanup: {} };
const server = await createServer({ configFile: false, envDir: false, root,
  cacheDir: resolve(output, ".vite"), optimizeDeps: { include: ["react", "react-dom/client", "react/jsx-runtime", "react-router", "radix-ui", "lucide-react", "zustand", "framer-motion"] },
  resolve: { dedupe: ["react", "react-dom"], alias: { "~": `${root}/app` } }, server: { host: "127.0.0.1", port: 0 },
  plugins: [tailwindcss(), { name: "synthetic-workshop-boundaries", configureServer(vite) {
    vite.middlewares.use("/t2-config.json", (_request, response) => {
      response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ backendPath: "https://synthetic.invalid" }));
    });
    vite.middlewares.use("/boundary-media", (request, response, next) => {
      const id = Number(request.url?.match(/reference-(\d)\.png/)?.[1]); if (!images[id - 1]) return next();
      response.setHeader("Content-Type", "image/png"); response.end(images[id - 1]);
    });
    vite.middlewares.use("/workshop-boundaries-fixture", (_request, response) => {
      response.setHeader("Content-Type", "text/html");
      response.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>工坊边界隔离验证</title><div id="root"></div><script type="module" src="/e2e/workshop-boundaries.fixture.tsx"></script></html>');
    });
  } }] });
let browser;
async function resume(page, heading) {
  await page.getByRole("dialog", { name: "检测到未完成的草稿", exact: true }).waitFor();
  await page.getByRole("button", { name: "继续", exact: true }).click();
  await page.getByRole("heading", { name: heading, exact: true }).waitFor();
}
const snapshot = page => page.evaluate(() => window.workshopBoundaries.snapshot());
async function references(page, ids) {
  const region = page.getByRole("region", { name: "外貌参考图", exact: true });
  assert.equal(await region.locator("img").count(), ids.length);
  for (let index = 0; index < ids.length; index++) {
    const image = region.locator("img").nth(index);
    await image.scrollIntoViewIfNeeded();
    const pixel = await image.evaluate(async element => {
      await element.decode(); const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d"); context.drawImage(element, 0, 0, 1, 1);
      return { width: element.naturalWidth, height: element.naturalHeight, pixel: [...context.getImageData(0, 0, 1, 1).data] };
    });
    assert.deepEqual(pixel, { width: 32, height: 32, pixel: [...colors[ids[index] - 1], 255] });
  }
  assert.deepEqual((await snapshot(page)).referenceImages.map(item => Number(item.url.match(/reference-(\d)/)[1])), ids);
}
async function swipeMemories(page) {
  const list = page.getByRole("button", { name: "列表", exact: true });
  if (await list.isVisible()) await list.tap();
  const viewport = page.locator(".workshop-memory-canvas-viewport");
  const inaccessible = await viewport.evaluate(el => {
    const { left, right } = el.getBoundingClientRect();
    return [...el.querySelectorAll(".workshop-memory-card-select")].filter(button => {
      const bounds = button.getBoundingClientRect();
      const x = bounds.left + bounds.width / 2;
      return x < Math.max(left, 0) || x > Math.min(right, innerWidth);
    }).map(button => button.getAttribute("aria-label"));
  });
  assert.deepEqual(inaccessible, [], "候选区纵向浏览时有卡片需要横向拖动画布才能点到");
  const selected = async () => (await snapshot(page)).step3.selectedMemoryIds;
  await viewport.locator(".workshop-memory-card-select").first().waitFor({ state: "visible" });
  const scrollPosition = () => viewport.evaluate(el => {
    let total = 0;
    for (let node = el; node; node = node.parentElement) total += node.scrollTop;
    return total;
  });
  const initial = await selected();
  const session = await page.context().newCDPSession(page);
  const first = viewport.locator(".workshop-memory-card-select").first();
  try {
    for (const area of ["卡面", "留白"]) {
      await first.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
      // 各版本的留白位置不同。用实际命中元素选起点，保证手势确实从卡面或卡间留白开始。
      const point = await viewport.evaluate((el, area) => {
        const b = el.getBoundingClientRect();
        const top = Math.max(105, Math.ceil(b.top + 3)), bottom = Math.min(innerHeight - 8, b.bottom - 3);
        for (let y = top; y < bottom; y += 5) {
          for (let x = Math.max(4, Math.ceil(b.left + 3)); x < Math.min(innerWidth - 4, b.right - 3); x += 5) {
            const target = document.elementFromPoint(x, y);
            if (!el.contains(target)) continue;
            const matches = area === "卡面" ? target.closest(".workshop-memory-card-select")
              : !target.closest("article,button,a,input");
            if (matches) return { x, y };
          }
        }
        return null;
      }, area);
      assert.ok(point, `画面内没有可落指的${area}`);
      const { x, y } = point;
      const before = await scrollPosition();
      for (let step = 0; step <= 8; step++) {
        await session.send("Input.dispatchTouchEvent", {
          type: step ? "touchMove" : "touchStart", touchPoints: [{ x, y: y - step * 12 }],
        });
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      // 旧版在列表内滚动，新版允许整个工坊滚动。两种都应产生真实的纵向位移。
      const distance = await scrollPosition() - before;
      assert.ok(distance > 10, `${area}滑动后没有发生纵向滚动，位移 ${distance}`);
      assert.deepEqual(await selected(), initial);
    }
  } finally {
    await session.detach();
  }
  await first.scrollIntoViewIfNeeded();
  const pressed = await first.getAttribute("aria-pressed");
  await first.tap();
  assert.notEqual(await first.getAttribute("aria-pressed"), pressed);
  await first.tap();
  assert.equal(await first.getAttribute("aria-pressed"), pressed);
  assert.deepEqual((await selected()).toSorted(), initial.toSorted());
}
async function locateNew(page, selected) {
  const viewport = page.locator(".workshop-memory-canvas-viewport");
  await viewport.focus(); await viewport.press("ArrowLeft"); await viewport.press("-");
  const isList = await page.locator(".workshop-memory-canvas").getAttribute("data-layout") === "list";
  const before = await page.locator(".workshop-memory-canvas-world").getAttribute("style");
  await page.getByRole("button", { name: "查看新增", exact: true }).click();
  const card = page.locator('[data-card-id="generated-last"]');
  assert.equal(await card.getAttribute("data-new"), "true");
  assert.equal(await card.getAttribute("data-selected"), String(selected));
  assert.equal(await card.locator(".workshop-memory-card-marker").textContent(), selected ? "✓ 已选" : "新生成");
  assert.equal(await card.locator(".workshop-memory-card-select").evaluate(element => element === document.activeElement), true);
  if (!isList) assert.notEqual(await page.locator(".workshop-memory-canvas-world").getAttribute("style"), before);
  const bounds = await card.boundingBox(), view = await viewport.boundingBox();
  assert.ok(bounds.x >= view.x - 1 && bounds.x + bounds.width <= view.x + view.width + 1);
  assert.ok(bounds.y >= view.y - 1 && bounds.y + bounds.height <= view.y + view.height + 1);
  await card.getByRole("button", { name: "阅读完整记忆", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "实际新增候选", exact: true });
  await dialog.waitFor(); assert.match(await dialog.innerText(), /末尾内容也须可读/);
  assert.equal(await dialog.locator(".workshop-memory-full-content").textContent(), (await snapshot(page)).step3Result.memoryCandidates.find(item => item.id === "generated-last").content);
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.locator('[data-slot="dialog-overlay"]').waitFor({ state: "detached" });
  await page.waitForFunction(() => document.querySelector('[data-card-id="generated-last"]')?.contains(document.activeElement));
}
try {
  await server.listen(); const origin = server.resolvedUrls.local[0]; receipt.origin = origin;
  browser = await chromium.launch({ headless: true, executablePath: process.env.T2_BROWSER_EXECUTABLE });
  const gesturesOnly = process.argv.includes("--gestures");
  const widths = gesturesOnly ? [360, 390, 440] : [1180, 390];
  const scenarios = gesturesOnly ? ["memory-unselected", "memory-selected"] : ["references", "memory-unselected", "memory-selected"];
  for (const width of widths) for (const scenario of scenarios) {
    const label = `${scenario}-${width}`, selected = scenario === "memory-selected";
    const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: width < 600, hasTouch: width < 600, reducedMotion: "reduce" });
    page.setDefaultTimeout(10000);
    page.on("pageerror", error => receipt.errors.push({ label, message: error.message }));
    page.on("response", response => { if (response.status() >= 400) receipt.errors.push({ label, message: `${response.status()} ${new URL(response.url()).pathname}` }); });
    page.on("console", message => { if (["error", "warning"].includes(message.type())) receipt.errors.push({ label, message: message.text() }); });
    await page.route("**/*", route => {
      if (new URL(route.request().url()).origin === new URL(origin).origin) return route.continue();
      receipt.externalRequests.push(route.request().url()); return route.abort();
    });
    try {
      await page.goto(`${origin}workshop-boundaries-fixture?case=${scenario.startsWith("memory") ? "memory" : "references"}&selected=${selected ? "yes" : "no"}`);
      assert.equal(await page.title(), "工坊边界隔离验证"); assert.ok(page.url().startsWith(origin));
      await resume(page, scenario === "references" ? "确认角色设定" : "选择初始记忆");
      if (gesturesOnly) {
        await swipeMemories(page);
        receipt.cases.push({ label, passed: true, checked: "卡面与留白滑动、点按与撤销" });
      } else if (scenario === "references") {
        await references(page, []);
        const region = page.getByRole("region", { name: "外貌参考图", exact: true });
        for (const id of [1, 2, 3]) {
          await region.locator('input[type="file"]').setInputFiles({ name: `reference-${id}.png`, mimeType: "image/png", buffer: images[id - 1] });
          await page.getByText(`最多保留 3 张参考图 · 已选 ${id} 张`, { exact: true }).waitFor();
          await references(page, Array.from({ length: id }, (_, index) => index + 1));
        }
        assert.equal(await region.getByRole("button", { name: "上传外貌参考图", exact: true }).isDisabled(), true);
        assert.equal(await region.locator('input[type="file"]').isDisabled(), true);
        assert.equal(await page.evaluate(() => window.workshopBoundaries.uploads().length), 3);
        await page.screenshot({ path: resolve(output, `${label}-limit.png`), fullPage: true });
        await page.reload(); await resume(page, "确认角色设定"); await references(page, [1, 2, 3]);
        const expand = region.getByRole("button", { name: "展开参考图 2", exact: true });
        await expand.focus(); await expand.press("Enter");
        assert.equal(await expand.getAttribute("aria-pressed"), "true");
        await region.getByRole("button", { name: "删除参考图 2", exact: true }).click();
        await page.getByText("最多保留 3 张参考图 · 已选 2 张", { exact: true }).waitFor();
        await references(page, [1, 3]);
        assert.equal(await region.getByRole("button", { name: "上传外貌参考图", exact: true }).isEnabled(), true);
        await page.reload(); await resume(page, "确认角色设定"); await references(page, [1, 3]);
        await region.locator('input[type="file"]').setInputFiles({ name: "reference-4.png", mimeType: "image/png", buffer: images[3] });
        await page.getByText("最多保留 3 张参考图 · 已选 3 张", { exact: true }).waitFor();
        await references(page, [1, 3, 4]);
        await page.getByRole("button", { name: "返回角色列表", exact: true }).click();
        await page.getByRole("heading", { name: "合成角色列表", exact: true }).waitFor();
        await page.getByRole("link", { name: "重开工坊", exact: true }).click();
        await resume(page, "确认角色设定"); await references(page, [1, 3, 4]);
        await page.screenshot({ path: resolve(output, `${label}-reopened.png`), fullPage: true });
        receipt.cases.push({ label, passed: true, decodedPixelsAndOrder: [1, 3, 4], limitDisabledAt: 3, reloadAndReopen: true });
      } else {
        if (width === 390) await swipeMemories(page);
        const first = page.locator('[data-card-id="existing-0"]');
        await first.getByRole("button", { name: "编辑 已有候选 1", exact: true }).focus();
        await first.getByRole("button", { name: "编辑 已有候选 1", exact: true }).press("Enter");
        await page.getByRole("textbox", { name: "记忆标题", exact: true }).fill("手工修改标题");
        await page.getByRole("textbox", { name: "记忆内容", exact: true }).fill("用户实际手改的合成内容，查看新增必须保留。");
        await page.getByRole("button", { name: "保存", exact: true }).click();
        const before = await snapshot(page);
        await locateNew(page, selected);
        assert.deepEqual(await snapshot(page), before, "locate/read/close keeps all candidate edits and selections");
        await page.screenshot({ path: resolve(output, `${label}-located.png`), fullPage: true });
        await page.getByRole("navigation", { name: "角色工坊进度", exact: true }).getByRole("button", { name: "角色设定", exact: true }).click();
        await page.getByRole("heading", { name: "确认角色设定", exact: true }).waitFor();
        await page.getByRole("button", { name: "继续选择记忆", exact: true }).click();
        await page.getByRole("heading", { name: "选择初始记忆", exact: true }).waitFor();
        await locateNew(page, selected);
        const after = await snapshot(page);
        assert.deepEqual(after.step3, before.step3); assert.deepEqual(after.step3Result, before.step3Result);
        await page.getByRole("button", { name: "返回角色列表", exact: true }).click();
        await page.getByRole("link", { name: "重开工坊", exact: true }).click();
        await resume(page, "选择初始记忆"); await locateNew(page, selected);
        await page.reload(); await resume(page, "选择初始记忆"); await locateNew(page, selected);
        const restored = await snapshot(page);
        assert.deepEqual(restored.step3, before.step3); assert.deepEqual(restored.step3Result, before.step3Result);
        await page.screenshot({ path: resolve(output, `${label}-restored.png`), fullPage: true });
        receipt.cases.push({ label, passed: true, generatedSelected: selected, focusAndFullReading: true, editsAndSelectionsPreserved: true, backReloadAndReopen: true });
      }
      assert.deepEqual(await page.evaluate(() => window.workshopBoundaries.forbiddenCalls()), []);
      assert.equal(await page.locator("vite-error-overlay").count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    } catch (error) {
      receipt.cases.push({ label, passed: false, failure: error.message });
      await page.screenshot({ path: resolve(output, `${label}-failure.png`), fullPage: true }); throw error;
    } finally { await page.close(); }
  }
  assert.deepEqual(receipt.errors, []); assert.deepEqual(receipt.externalRequests, []);
} finally {
  await browser?.close(); await server.close();
  receipt.cleanup = { browserClosed: !browser?.isConnected(), temporaryServerClosed: !server.httpServer?.listening };
  await writeFile(resolve(output, "receipt.json"), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify(receipt));
}
