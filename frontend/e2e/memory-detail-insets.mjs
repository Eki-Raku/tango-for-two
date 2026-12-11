// 在编译出的记忆页打开同一条合成记忆，检查关闭按钮在不同可用屏幕范围内能否实际点到。
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { preview } from "vite";
import { createGraphPreviewFixture } from "./memory-graph-preview.fixture.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const server = await preview({root, configFile: false, build: {outDir: "build-game-app/client"},
  preview: {host: "127.0.0.1", port: 0}});
const address = server.httpServer.address();
assert.ok(address && typeof address !== "string", "预览服务需要监听本机 TCP 端口");
const origin = "http://127.0.0.1:" + address.port;
const backend = "http://127.0.0.1:55446";
const browser = await chromium.launch();
const context = await browser.newContext({hasTouch: true, viewport: {width: 390, height: 900}});
const fixture = createGraphPreviewFixture();
const unexpected = [];
let checks = 0;
try {
  await context.addInitScript(scope => {
    localStorage.setItem("t2_auth_session_v2", JSON.stringify({version: 2, backendScope: scope,
      tokenVersion: 1, accessToken: "synthetic-access", sessionId: "synthetic-session"}));
  }, backend);
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && url.pathname === "/t2-config.json")
      return route.fulfill({json: {backendPath: backend}});
    if (url.origin === backend && url.pathname.startsWith("/api/")) return fixture.handle(route);
    if (url.origin === origin || ["blob:", "data:"].includes(url.protocol)) return route.continue();
    unexpected.push(url.origin);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(origin + "/memory");
  const nodes = page.locator("[data-memory-node-core]");
  await nodes.first().waitFor();
  const visible = await nodes.evaluateAll(elements => elements.findIndex(node => {
    const box = node.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return hit?.closest("[data-memory-node]") === node.closest("[data-memory-node]");
  }));
  assert.ok(visible >= 0);
  await nodes.nth(visible).tap();
  const previewCard = page.locator("[data-memory-preview]");
  const open = previewCard.locator("[data-preview-open-detail]");
  await open.waitFor();
  for (const [width, height] of [[320, 570], [390, 844], [639, 720], [640, 720], [896, 376], [1180, 757]]) {
    await page.setViewportSize({width, height});
    for (const area of [[0, 0, 0, 0], [44, 16, 24, 12], [24, 44, 8, 32]]) {
      await page.evaluate(insets => {
        ["top", "right", "bottom", "left"].forEach((edge, i) => {
          document.documentElement.style.setProperty("--safe-" + edge, insets[i] + "px");
        });
      }, area);
      await open.tap();
      const dialog = page.getByRole("dialog");
      const close = dialog.getByRole("button", {name: "关闭记忆详情", exact: true});
      const bounds = await close.evaluate(async button => {
        const sheet = button.closest('[role="dialog"]');
        const animations = sheet.getAnimations();
        for (const anim of animations) {
          anim.pause();
          anim.currentTime = 0;
        }
        const first = sheet.getBoundingClientRect().toJSON();
        for (const anim of animations) anim.play();
        await Promise.all(animations.map(anim => anim.finished));
        const rect = button.getBoundingClientRect();
        return {first, rect: rect.toJSON(), upperHit: button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + 2))};
      });
      const {rect, first, upperHit} = bounds;
      const description = JSON.stringify({width, height, area, bounds});
      if (width < 640) assert.ok(Math.abs(first.left) < 1 && Math.abs(first.right - width) < 1, description);
      assert.ok(rect.top >= area[0] && rect.right <= width - area[1] + 1
        && rect.bottom <= height - area[2] + 1 && rect.left >= area[3], description);
      assert.ok(rect.width >= 44 && rect.height >= 44 && upperHit, description);
      await page.touchscreen.tap(rect.x + rect.width / 2, rect.y + 2);
      await dialog.waitFor({state: "hidden"});
      assert.equal(await previewCard.isVisible(), true);
      checks++;
    }
  }
  assert.deepEqual(unexpected, []);
  console.log(checks + " 组视口和安全区组合均能从记忆详情点回预览。");
} finally {
  await browser.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
