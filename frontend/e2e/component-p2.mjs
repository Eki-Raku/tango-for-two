// 公共组件技术回归；不连接业务 API，不替代 Dot 的真实页面验收。
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright";
import tailwindcss from "@tailwindcss/vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = `${root}/output/playwright/component-p2`;
await mkdir(output, { recursive: true });
const server = await createServer({
  configFile: false, envDir: false, root, cacheDir: "node_modules/.vite/component-p2",
  optimizeDeps: { include: ["react", "react-dom/client", "react/jsx-runtime", "radix-ui", "lucide-react", "@radix-ui/react-slot", "class-variance-authority", "clsx", "tailwind-merge"] },
  resolve: { dedupe: ["react", "react-dom"], alias: { "~": `${root}/app` } },
  server: { host: "127.0.0.1", port: 0 },
  plugins: [tailwindcss(), { name: "p2-fixture", configureServer(vite) {
    vite.middlewares.use("/render-boundary", (_req, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end('<div id="root"></div><script type="module" src="/e2e/render-boundary.fixture.tsx"></script>');
    });
    vite.middlewares.use("/p2-fixture", (_req, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>T2 P2 Fixture</title><div id="root"></div><script type="module" src="/e2e/component-p2.fixture.tsx"></script></html>');
    });
  } }],
});
let browser;
const errors = [];
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  async function setup(mobile = false) {
    const page = await browser.newPage({ viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 }, hasTouch: mobile, isMobile: mobile });
    page.setDefaultTimeout(7000);
    page.on("pageerror", error => errors.push(error.message));
    await page.route("https://**", route => route.abort());
    await page.goto(`${server.resolvedUrls.local[0]}p2-fixture`);
    await page.getByRole("heading", { name: "P2 公共组件技术夹具" }).waitFor();
    return page;
  }
  const recovery = await browser.newPage();
  try {
    await recovery.goto(new URL("/render-boundary", server.resolvedUrls.local[0]).href);
    await recovery.getByText("64 种页面切换顺序通过", { exact: true }).waitFor({ timeout: 12_000 });
  } finally {
    await recovery.close();
  }
  const page = await setup();
  const appearance = page.getByRole("button", { name: "上传外貌参考图", exact: true });
  const sticker = page.getByRole("button", { name: "上传角色表情包", exact: true });
  const png = { name: "same.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==", "base64") };
  const gif = { name: "same.gif", mimeType: "image/gif", buffer: Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64") };
  async function choose(button, file, key = "Enter") {
    await button.focus();
    await page.waitForTimeout(150);
    const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout: 5000 }), button.press(key)]);
    await chooser.setFiles(file ? [file] : []);
    await page.waitForTimeout(150);
  }
  await choose(appearance, null);
  assert.equal(await page.evaluate(() => window.p2.appearanceCount()), 0, "取消不启动上传");
  assert.equal(await appearance.isEnabled(), true);
  const description = await appearance.getAttribute("aria-describedby");
  assert.ok(description);
  assert.match(await page.locator(`[id="${description}"]`).textContent(), /最多保留 1 张参考图/);
  await choose(appearance, png);
  assert.equal(await appearance.isDisabled(), true);
  await page.evaluate(() => window.p2.finishAppearance(false));
  await page.getByText("模拟参考图失败", { exact: true }).waitFor();
  assert.equal(await appearance.isEnabled(), true, "失败后可重试");
  await choose(appearance, png, "Space");
  await page.evaluate(() => window.p2.finishAppearance(true));
  await appearance.waitFor();
  await page.waitForTimeout(50);
  assert.equal(await page.evaluate(() => window.p2.appearanceCount()), 2, "同一文件重复选择");
  assert.equal(await page.getByText("模拟参考图失败", { exact: true }).count(), 0);
  await page.getByRole("button", { name: "切换参考图容量" }).click();
  assert.equal(await appearance.isDisabled(), true);
  const referenceSize = await page.locator('.workshop-reference-pack-card').evaluate(el => ({ width: getComputedStyle(el).width, height: getComputedStyle(el).height }));
  const triggerSize = await appearance.evaluate(el => ({ width: getComputedStyle(el).width, height: getComputedStyle(el).height }));
  assert.deepEqual(triggerSize, referenceSize, "上传入口保留参考图卡片尺寸");
  assert.match(await page.locator(`[id="${description}"]`).textContent(), /已选 1 张/);
  await page.getByRole("button", { name: "切换参考图容量" }).click();
  await choose(sticker, null);
  assert.equal(await page.evaluate(() => window.p2.stickerCount()), 0);
  await choose(sticker, gif);
  assert.equal(await sticker.isDisabled(), true);
  await page.evaluate(() => window.p2.finishSticker(false));
  await page.getByText("模拟表情包失败", { exact: true }).waitFor();
  await choose(sticker, gif, "Space");
  await page.evaluate(() => window.p2.finishSticker(true));
  await page.getByText("表情包已保存", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.p2.stickerCount()), 2);
  assert.equal(await page.locator('input[type="file"][accept*="gif"]').count(), 1, "格式归属没有合并");

  const sharing = page.getByRole("switch", { name: "分享近况", exact: true });
  const interest = page.getByRole("switch", { name: "启用持续兴趣项目", exact: true });
  const recall = page.getByRole("switch", { name: "回顾往事", exact: true });
  await sharing.waitFor();
  await page.getByText("本次回顾未完成", { exact: true }).waitFor();
  assert.equal(await sharing.getAttribute("aria-checked"), "true");
  assert.equal(await interest.getAttribute("aria-checked"), "true");
  assert.equal(await recall.getAttribute("aria-checked"), "true");
  await page.getByText("已开启 · 当前处于免打扰时段", { exact: true }).waitFor();
  await page.getByText("生活推进因账号Credits额度暂停，项目等待恢复。", { exact: true }).waitFor();
  assert.equal(await page.getByText("可以分享新近况", { exact: false }).count(), 0);
  await page.evaluate(() => window.p2.failSave());
  await sharing.click();
  await page.getByRole("alert").filter({ hasText: "模拟保存失败" }).waitFor();
  assert.equal(await sharing.getAttribute("aria-checked"), "true", "失败保留已确认偏好");
  await page.getByRole("region", { name: "能力设置", exact: true }).filter({ has: sharing })
    .getByRole("button", { name: "刷新能力状态", exact: true }).click();
  await sharing.click();
  await page.getByRole("status").filter({ hasText: /^已关闭$/ }).waitFor();
  assert.equal(await sharing.getAttribute("aria-checked"), "false");
  await page.getByText("等待下一次日常活动", { exact: true }).waitFor();

  async function checkMonthlyDetails(scope) {
    const item = scope.locator(".schedule-month-item").first();
    const trigger = item.locator("summary");
    const description = item.locator(".schedule-item-detail");
    await trigger.waitFor();
    assert.equal(await description.isVisible(), false);
    await trigger.press("Enter");
    await description.waitFor();
    assert.match(await description.innerText(), /这是尚未发生的计划详情/);
    assert.equal(await trigger.evaluate(el => el === document.activeElement), true);
    await trigger.press("Space");
    await description.waitFor({ state: "hidden" });
  }
  await checkMonthlyDetails(page.locator("#scroll-parent"));
  async function nestedDetails(p, kind) {
    await p.getByRole("button", { name: `打开 Worldline ${kind}`, exact: true }).click();
    const parent = p.getByRole("dialog", { name: `Worldline ${kind}`, exact: true });
    await parent.waitFor();
    await checkMonthlyDetails(parent);
    await p.screenshot({ path: `${output}/nested-${kind.toLowerCase()}-${p.viewportSize().width}.png` });
    await p.keyboard.press("Escape");
    await parent.waitFor({ state: "hidden" });
    assert.deepEqual(await p.evaluate(() => window.p2.browserErrors()), []);
  }
  await nestedDetails(page, "Dialog");
  await nestedDetails(page, "Sheet");
  await page.evaluate(() => window.p2.holdSaves());
  const intensity = page.getByRole('radio', { name: /丰富/ });
  await intensity.locator('..').click();
  await page.waitForFunction(() => window.p2.pendingSaves().length === 1);
  await page.getByRole('button', { name: '切换能力角色', exact: true }).click();
  await page.getByRole('radio', { name: /标准/ }).waitFor();
  await page.waitForTimeout(100);
  assert.equal(await intensity.isEnabled(), true, '离开旧角色后释放生活保存忙态');
  await intensity.locator('..').click();
  await page.waitForFunction(() => window.p2.pendingSaves().length === 2);
  await page.evaluate(() => window.p2.finishSave(0, false));
  await page.waitForTimeout(100);
  assert.equal(await intensity.isDisabled(), true, '旧保存不能释放新角色忙态');
  assert.equal(await page.getByRole('alert').filter({ hasText: '旧角色保存失败' }).count(), 0);
  await page.evaluate(() => window.p2.finishSave(1, true));
  await page.waitForTimeout(100);
  assert.equal(await intensity.isEnabled(), true);
  assert.equal(await intensity.isChecked(), true);
  for (const name of ['启用持续兴趣项目', '回顾往事', '分享近况']) {
    const control = page.getByRole('switch', { name, exact: true });
    const index = await page.evaluate(() => window.p2.pendingSaves().length);
    await control.click();
    await page.waitForFunction(i => window.p2.pendingSaves().length === i + 1, index);
    await page.getByRole('button', { name: '切换能力角色', exact: true }).click();
    await control.click({ trial: true });
    const enabledBefore = await control.getAttribute('aria-checked');
    await control.click();
    await page.waitForFunction(i => window.p2.pendingSaves().length === i + 2, index);
    await page.evaluate(i => window.p2.finishSave(i, false), index);
    await page.waitForTimeout(100);
    assert.equal(await control.isDisabled(), true, `${name}旧保存不能解除新角色忙态`);
    assert.equal(await page.getByRole('alert').filter({ hasText: '旧角色保存失败' }).count(), 0);
    await page.evaluate(i => window.p2.finishSave(i + 1, true), index);
    await control.click({ trial: true });
    assert.notEqual(await control.getAttribute('aria-checked'), enabledBefore);
  }
  for (const [button, file, countName, finishName] of [
    [appearance, png, 'appearanceCount', 'finishAppearanceAt'], [sticker, gif, 'stickerCount', 'finishStickerAt'],
  ]) {
    const before = await page.evaluate(name => window.p2[name](), countName);
    await button.focus();
    const opened = page.waitForEvent('filechooser');
    await button.press('Enter');
    const chooser = await opened;
    await page.getByRole('button', { name: '切换素材角色', exact: true }).click();
    await chooser.setFiles([file]);
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(name => window.p2[name](), countName), before, '旧角色选择器不能上传到新角色');
    await button.focus();
    const openedAgain = page.waitForEvent('filechooser');
    await button.press('Space');
    const abaChooser = await openedAgain;
    await page.getByRole('button', { name: '切换素材角色', exact: true }).click();
    await page.getByRole('button', { name: '切换素材角色', exact: true }).click();
    await abaChooser.setFiles([file]);
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(name => window.p2[name](), countName), before, 'A→B→A 也不接收旧选择器');
    await choose(button, file);
    await button.press('Enter');
    assert.equal(await page.evaluate(name => window.p2[name](), countName), before + 1, '忙态键盘不能重复提交');
    await page.getByRole('button', { name: '切换素材角色', exact: true }).click();
    await choose(button, file);
    await page.evaluate(([name, index]) => window.p2[name](index, false), [finishName, before]);
    await page.waitForTimeout(100);
    assert.equal(await button.isDisabled(), true, '旧上传不能释放新角色上传忙态');
    assert.equal(await page.getByText('模拟参考图失败', { exact: true }).count(), 0);
    await page.evaluate(([name, index]) => window.p2[name](index, true), [finishName, before + 1]);
    await page.waitForTimeout(100);
    assert.equal(await button.isEnabled(), true);
  }
  const row = page.locator("#scroll-parent .schedule-month-item").first();
  const trigger = row.locator("summary");
  for (const change of ["切换世界线角色", "刷新世界线修订"]) {
    await trigger.press("Enter");
    assert.equal(await row.getAttribute("open"), "");
    await page.getByRole("button", { name: change, exact: true }).click();
    assert.equal(await row.getAttribute("open"), null, "月度详情不会带入新角色或生成版本");
  }
  const mobile = await setup(true);
  await checkMonthlyDetails(mobile.locator("#scroll-parent"));
  await nestedDetails(mobile, "Dialog");
  await nestedDetails(mobile, "Sheet");
  await mobile.screenshot({ path: `${output}/mobile.png` });
  assert.deepEqual(errors, []);
  console.log("PASS: keyboard file chooser/cancel/reselection/failure recovery, capability preference vs execution, monthly details in standalone and layered views, chooser role/ABA ownership and late-save busy guards");
} finally {
  await browser?.close();
  await server.close();
}
