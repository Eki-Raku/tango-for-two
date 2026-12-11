// 公共组件技术回归；不连接业务 API，不替代 Dot 的真实页面验收。
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright";
import tailwindcss from "@tailwindcss/vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = `${root}/output/playwright/t2-help`;
await mkdir(output, { recursive: true });
const server = await createServer({
  configFile: false, envDir: false, root, cacheDir: "node_modules/.vite/t2-help",
  optimizeDeps: { include: ["react", "react-dom/client", "react/jsx-runtime", "radix-ui", "lucide-react", "@radix-ui/react-slot", "class-variance-authority", "clsx", "tailwind-merge"] },
  resolve: { dedupe: ["react", "react-dom"], alias: { "~": `${root}/app` } },
  server: { host: "127.0.0.1", port: 0 },
  plugins: [tailwindcss(), { name: "help-fixture", configureServer(vite) {
    vite.middlewares.use("/help-fixture", (_req, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>T2 Help Fixture</title><div id="root"></div><script type="module" src="/e2e/t2-help.fixture.tsx"></script></html>');
    });
  } }],
});
let browser;
const errors = [];
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true });
  async function pageFor(options) {
    const page = await browser.newPage(options);
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
    await page.goto(`${origin}help-fixture`);
    await page.getByRole("heading", { name: "公共帮助组件技术夹具" }).waitFor();
    assert.equal(await page.title(), "T2 Help Fixture");
    assert.equal(await page.locator("vite-error-overlay").count(), 0);
    return page;
  }
  const page = await pageFor({ viewport: { width: 1280, height: 800 } });
  const help = page.getByRole("button", { name: "兼容说明", exact: true });
  const tip = page.getByRole("tooltip", { name: "兼容说明内容", exact: true });
  const outside = page.locator("#outside");
  await help.hover();
  await tip.waitFor();
  assert.equal(await help.getAttribute("title"), null);
  assert.equal(await help.getAttribute("aria-describedby"), await tip.getAttribute("id"));
  assert.equal(await help.getAttribute("aria-expanded"), "true");
  const tipBox = await tip.boundingBox();
  await page.mouse.move(tipBox.x + 10, tipBox.y + 10);
  await page.waitForTimeout(180);
  assert.equal(await tip.isVisible(), true, "说明可移入阅读");
  await outside.hover();
  await tip.waitFor({ state: "hidden" });
  await help.focus();
  await tip.waitFor();
  assert.equal(await help.evaluate(el => el === document.activeElement), true);
  await page.keyboard.press("Escape");
  await tip.waitFor({ state: "hidden" });
  await page.waitForTimeout(180);
  assert.equal(await tip.count(), 0, "Escape 不因保留焦点重开");
  await outside.focus();
  await help.focus();
  await page.keyboard.press("Enter");
  await outside.hover();
  assert.equal(await tip.isVisible(), true, "键盘点击固定");
  await page.keyboard.press(" ");
  await tip.waitFor({ state: "hidden" });
  await help.click();
  await outside.hover();
  assert.equal(await tip.isVisible(), true, "鼠标点击固定");
  await outside.click();
  await tip.waitFor({ state: "hidden" });
  assert.equal(await outside.evaluate(el => el === document.activeElement), true, "外点不抢焦点");
  await help.focus();
  await page.keyboard.press("Tab");
  await tip.waitFor({ state: "hidden" });

  const delayedTip = page.getByRole("tooltip", { name: "延迟说明内容", exact: true });
  const delayed = page.getByRole("button", { name: "延迟说明", exact: true });
  await delayed.hover();
  await page.waitForTimeout(80);
  assert.equal(await delayedTip.count(), 0);
  await outside.hover();
  await page.waitForTimeout(350);
  assert.equal(await delayedTip.count(), 0, "离开取消延迟");
  await delayed.hover();
  await delayedTip.waitFor();
  await outside.hover();
  await delayedTip.waitFor({ state: "hidden" });
  await delayed.focus();
  await delayedTip.waitFor({ timeout: 250 });
  await page.keyboard.press("Escape");
  await delayed.hover();
  await page.getByRole("button", { name: "切换挂载" }).click();
  await page.waitForTimeout(350);
  assert.equal(await delayedTip.count(), 0, "卸载清理延迟");

  const edge = page.getByRole("button", { name: "边缘说明", exact: true });
  const edgeTip = page.getByRole("tooltip", { name: /^边界说明内容/ });
  async function checkBounds(p) {
    const box = await edgeTip.boundingBox();
    const viewport = p.viewportSize();
    assert.ok(box && box.x >= 11 && box.y >= 11 && box.x + box.width <= viewport.width - 11 && box.y + box.height <= viewport.height - 11, JSON.stringify(box));
  }
  await edge.click();
  await edgeTip.waitFor();
  await page.waitForTimeout(100);
  await checkBounds(page);
  assert.equal(await edgeTip.getAttribute("data-side"), "top");
  await page.screenshot({ path: `${output}/desktop.png` });
  await page.setViewportSize({ width: 320, height: 480 });
  await page.waitForTimeout(100);
  await checkBounds(page);
  await page.evaluate(() => {
    document.documentElement.classList.add("dark");
    const edge = document.querySelector("#edge");
    if (!(edge instanceof HTMLElement)) throw new Error("找不到边缘帮助按钮");
    edge.style.left = "0";
    edge.style.right = "auto";
  });
  await page.waitForTimeout(100);
  await checkBounds(page);
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(100);
  await checkBounds(page);
  await page.screenshot({ path: `${output}/narrow-dark.png` });

  const mobile = await pageFor({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });
  const mobileHelp = mobile.getByRole("button", { name: "兼容说明", exact: true });
  const mobileTip = mobile.getByRole("tooltip");
  await mobileHelp.dispatchEvent("pointerenter", { pointerType: "touch" });
  assert.equal(await mobileTip.count(), 0);
  await mobileHelp.tap();
  await mobileTip.waitFor();
  assert.equal(await mobileHelp.getAttribute("aria-describedby"), await mobileTip.getAttribute("id"));
  await mobile.waitForFunction(() => {
    const target = document.querySelector('[aria-label="兼容说明"]')?.getBoundingClientRect();
    return target && target.width >= 43.9 && target.height >= 43.9;
  });
  const target = await mobileHelp.boundingBox();
  assert.ok(target.width >= 43.9 && target.height >= 43.9, JSON.stringify({ target, css: await mobileHelp.evaluate(el => ({ width: getComputedStyle(el).width, height: getComputedStyle(el).height, coarse: matchMedia("(any-pointer: coarse)").matches, scale: visualViewport.scale })) }));
  await mobileHelp.tap();
  await mobileTip.waitFor({ state: "hidden" });
  await mobileHelp.tap();
  await mobile.locator("#outside").tap();
  await mobileTip.waitFor({ state: "hidden" });
  const modeHelp = mobile.getByRole("button", { name: "交流方式说明" });
  const modeTip = mobile.getByRole("tooltip", { name: /^远程聊天像互发消息/ });
  await modeHelp.tap();
  await modeTip.waitFor();
  await mobile.locator("#outside").tap();
  await modeTip.waitFor({ state: "hidden" });
  const remoteMode = mobile.getByRole("radio", { name: "远程聊天", exact: true });
  await remoteMode.tap();
  assert.equal(await remoteMode.getAttribute("aria-checked"), "true");
  await modeHelp.tap();
  await modeTip.waitFor();
  await mobile.screenshot({ path: `${output}/touch.png` });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, origin, viewports: ["1280x800", "320x480 dark", "390x700 touch"], errors, screenshots: output }));
} finally {
  await browser?.close();
  await server.close();
}
