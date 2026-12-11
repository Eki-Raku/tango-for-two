// 公共组件技术回归；不连接业务 API，不替代 Dot 的真实页面验收。
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright";
import tailwindcss from "@tailwindcss/vite";
import { assertDialogTabEdges } from "./dialog-tab-cycle.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = process.env.T2_COMPONENT_OUTPUT || `${root}/output/playwright/component-p1`;
await mkdir(output, { recursive: true });
const server = await createServer({
  configFile: false, envDir: false, root, cacheDir: "node_modules/.vite/component-p1",
  optimizeDeps: { include: ["react", "react-dom/client", "react/jsx-runtime", "radix-ui", "lucide-react", "@radix-ui/react-slot", "class-variance-authority", "clsx", "tailwind-merge"] },
  resolve: { dedupe: ["react", "react-dom"], alias: { "~": `${root}/app` } },
  server: { host: "127.0.0.1", port: 0 },
  plugins: [tailwindcss(), { name: "p1-fixture", configureServer(vite) {
    vite.middlewares.use("/t2-config.json", (_req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ backendPath: "https://fixture.invalid" }));
    });
    vite.middlewares.use("/p1-fixture", (_req, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>T2 P1 Fixture</title><div id="root"></div><script type="module" src="/e2e/component-p1.fixture.tsx"></script></html>');
    });
  } }],
});
let browser;
const errors = [];
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  async function setup(viewport, touch = false) {
    const page = await browser.newPage({ viewport, hasTouch: touch, isMobile: touch });
    page.on("pageerror", error => errors.push(error.message));
    await page.route("https://**", route => route.abort());
    await page.goto(`${server.resolvedUrls.local[0]}p1-fixture`);
    await page.getByRole("heading", { name: "P1 公共组件技术夹具" }).waitFor();
    return page;
  }
  const page = await setup({ width: 1280, height: 800 });
  async function checkHitAreas(page, touch = false) {
    const click = locator => touch ? locator.tap() : locator.click();
    for (const [title, body] of [["input-title","hit-input"],["textarea-title","hit-textarea"],["select-title","hit-select"],["check-title","hit-check"]]) {
      await page.locator("#outside").focus();
      await click(page.locator(`#${title}`));
      assert.equal(await page.locator(`#${body}`).evaluate(el => el === document.activeElement), false, `${title} 不转发焦点`);
      assert.equal(await page.getByRole("listbox").count(), 0, "标题不打开选项");
    }
    assert.equal(await page.locator("#hit-check").getAttribute("aria-checked"), "false");
    await click(page.locator("#hit-input")); await page.locator("#hit-input").fill("测试称呼");
    await click(page.locator("#hit-textarea")); await page.locator("#hit-textarea").fill("测试简介");
    await click(page.locator("#hit-select")); await click(page.getByRole("option",{name:"第二项",exact:true}));
    assert.equal(await page.locator("#hit-select").textContent(),"第二项");
    await click(page.locator("#hit-check"));
    assert.equal(await page.locator("#hit-check").getAttribute("aria-checked"), "true");
    await page.locator("#hit-check").press("Space");
    assert.equal(await page.locator("#hit-check").getAttribute("aria-checked"), "false", "键盘切换保留");
    await click(page.locator("#label-help")); await page.getByText("帮助已打开",{exact:true}).waitFor();
    assert.equal(await page.locator("#hit-check").getAttribute("aria-checked"), "false", "说明按钮不转发复选框");
    await page.locator("#hit-select").press("Space"); await page.locator("#hit-select").press("Home"); await page.locator("#hit-select").press("Enter");
    await page.getByRole("listbox").waitFor({state:"hidden"});
    await page.locator("#outside").focus();
    await page.locator("#hit-area").screenshot({path:`${output}/hit-area-${touch ? "mobile" : "desktop"}.png`});
  }
  await checkHitAreas(page);
  const dialog = page.getByRole("dialog", { name: "确认操作" });
  await page.locator("#open").click();
  await dialog.waitFor();
  await page.waitForTimeout(350);
  assert.equal(await page.locator("body").getAttribute("data-scroll-locked"), "1");
  await page.getByRole("button", { name: "切换长内容", exact: true }).click();
  const select = page.getByRole("combobox", { name: "普通单选", exact: true });
  await select.press("Space");
  let selectMenu = page.getByRole("listbox");
  await selectMenu.waitFor();
  assert.notEqual(await selectMenu.evaluate(el => getComputedStyle(el).pointerEvents), "none", "模态内公共单选菜单必须能接受指针");
  await page.getByRole("option", { name: "第二项", exact: true }).hover();
  await page.screenshot({ path: `${output}/nested-select.png` });
  assert.equal(await page.getByRole("option", { name: "第二项", exact: true }).evaluate(el => {
    const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  }), true, "选项中心命中菜单内元素");
  await page.getByRole("option", { name: "第二项", exact: true }).click();
  await selectMenu.waitFor({ state: "hidden" });
  assert.equal(await dialog.isVisible(), true, "选项点击不关闭外层模态");
  assert.equal(await page.locator("#selection").textContent(), "second");
  await select.press("Space");
  await page.getByRole("listbox").waitFor();
  await select.press("Escape");
  await page.getByRole("listbox").waitFor({ state: "hidden" });
  assert.equal(await dialog.isVisible(), true, "单选第一个 Escape 只关闭菜单");
  assert.equal(await select.evaluate(el => el === document.activeElement), true);
  assert.equal(await page.locator("body").getAttribute("data-scroll-locked"), "1");
  await select.press("Space");
  await select.press("Home");
  await select.press("ArrowDown");
  await select.press("Enter");
  assert.equal(await page.locator("#selection").textContent(), "second", "方向键跳过禁用项");
  await select.press("Space");
  await select.press("Home");
  await select.press("Tab");
  await page.getByRole("listbox").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#selection").textContent(), "second", "Tab 不提交高亮项");
  const content = dialog.locator('.theme-dialog-content-wide');
  assert.equal(await content.evaluate(el => el.scrollHeight > el.clientHeight), true);
  const footerBefore = await page.getByRole("button", { name: "切换 busy", exact: true }).boundingBox();
  assert.ok(footerBefore.y >= 0 && footerBefore.y + footerBefore.height <= 800);
  await content.hover();
  await page.mouse.wheel(0, 900);
  await page.waitForTimeout(100);
  assert.ok(await content.evaluate(el => el.scrollTop) > 0);
  const footerAfter = await page.getByRole("button", { name: "切换 busy", exact: true }).boundingBox();
  assert.equal(footerAfter.y, footerBefore.y, "长内容内部滚动不移动确认操作");
  await page.screenshot({ path: `${output}/wide-long-form.png` });
  await page.getByRole("button", { name: "切换长内容", exact: true }).click();
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press(key);
      assert.equal(await dialog.evaluate(el => el.contains(document.activeElement)), true,
        `第 ${i + 1} 次 ${key} 后焦点需留在对话框：${await page.evaluate(() =>
          document.activeElement?.matches("body") ? "body" : (document.activeElement?.outerHTML || "").slice(0, 240))}`);
    }
  }
  await assertDialogTabEdges(page, dialog,
    dialog.getByRole("button", { name: "关闭弹窗", exact: true }),
    dialog.getByRole("button", { name: "切换 busy", exact: true }));
  await page.getByRole("button", { name: "切换请求状态" }).click();
  await page.keyboard.press("Escape");
  assert.equal(await dialog.isVisible(), true, "busy 不接受 Escape");
  await page.mouse.click(5, 5);
  assert.equal(await dialog.isVisible(), true, "busy 不接受外点");
  await page.getByRole("button", { name: "切换请求状态" }).click();
  const combo = page.getByRole("combobox", { name: /国家 \/ 地区与时区/ });
  await page.locator('label').filter({hasText:"国家 / 地区与时区"}).click();
  assert.equal(await combo.getAttribute("aria-expanded"), "false", "时区标题不展开搜索");
  assert.equal(await combo.evaluate(el => el === document.activeElement), false);
  await combo.focus();
  await page.getByRole("listbox").waitFor();
  assert.equal(await page.locator("#changes").textContent(), "0", "focus 不改真实时区");
  await combo.fill("东京");
  await page.keyboard.press("ArrowDown");
  const activeId = await combo.getAttribute("aria-activedescendant");
  assert.ok(activeId);
  assert.equal(await page.locator(`[id="${activeId}"]`).getAttribute("role"), "option");
  await page.keyboard.press("Enter");
  await page.getByRole("listbox").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#value").textContent(), "Asia/Tokyo");
  assert.equal(await page.locator("#changes").textContent(), "1");
  await combo.click();
  await combo.fill("新加坡");
  await combo.press("Enter");
  assert.equal(await page.locator("#changes").textContent(), "1", "未明确激活选项的 Enter 不提交");
  await combo.press("Tab");
  await page.getByRole("listbox").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#value").textContent(), "Asia/Tokyo", "Tab 不提交查询文字");
  await combo.click();
  await combo.fill("新加坡");
  await combo.press("Escape");
  assert.equal(await dialog.isVisible(), true);
  assert.equal(await page.locator("#changes").textContent(), "1", "Escape 不改值");
  await combo.click();
  await page.getByRole("listbox").waitFor();
  await combo.fill("不存在的时区");
  await page.getByText("没有匹配的时区").waitFor();
  await combo.press("Enter");
  assert.equal(await page.locator("#changes").textContent(), "1");
  await combo.press("Escape");
  assert.equal(await dialog.isVisible(), true, "首个 Escape 只收起选项");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.waitForTimeout(350);
  assert.equal(await page.locator("#open").evaluate(el => el === document.activeElement), true, "恢复外部焦点");
  assert.equal(await page.locator("body").getAttribute("data-scroll-locked"), null);
  const standalone = page.getByRole("combobox", { name: "独立单选", exact: true });
  await standalone.click();
  await page.getByRole("option", { name: "未填写", exact: true }).click();
  assert.equal(await page.locator("#selection").textContent(), "none");
  await standalone.press("Space");
  await standalone.press("End");
  await standalone.press("Enter");
  assert.equal(await page.locator("#selection").textContent(), "second");
  await standalone.press("Space");
  await page.locator("#outside").click();
  await page.getByRole("listbox").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#outside").evaluate(el => el === document.activeElement), true, "独立菜单外点不抢回焦点");
  await page.locator("#bare").click();
  const bare = page.getByRole("dialog", { name: "无说明确认", exact: true });
  await bare.waitFor();
  assert.equal(await bare.getAttribute("aria-describedby"), null, "无说明不声明不存在的描述");
  await page.keyboard.press("Escape");
  await bare.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "打开 Sheet", exact: true }).click();
  await page.locator("#nested").click();
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.waitForTimeout(350);
  assert.equal(await page.getByRole("dialog", { name: "外层 Sheet" }).isVisible(), true);
  assert.equal(await page.locator("#nested").evaluate(el => el === document.activeElement), true);
  await page.locator("#nested-default").click();
  const defaultDialog = page.getByRole("dialog", { name: "默认确认", exact: true });
  await defaultDialog.waitFor();
  await assertDialogTabEdges(page, defaultDialog,
    defaultDialog.getByRole("textbox", { name: "默认弹窗输入", exact: true }),
    defaultDialog.getByRole("button", { name: "关闭弹窗", exact: true }));
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${output}/nested-default.png` });
  const overlayZ = await page.locator('[data-slot="dialog-overlay"][data-state="open"]').last().evaluate(el => Number(getComputedStyle(el).zIndex));
  const sheetZ = await page.locator('[data-slot="sheet-content"]').evaluate(el => Number(getComputedStyle(el).zIndex));
  assert.ok(overlayZ >= sheetZ, "新确认遮罩必须覆盖外层 Sheet，而非在旧面板下绘制");
  await page.keyboard.press("Escape");
  await defaultDialog.waitFor({ state: "hidden" });
  await page.waitForTimeout(250);
  assert.equal(await page.locator("#nested-default").evaluate(el => el === document.activeElement), true);
  assert.notEqual(await page.locator("body").getAttribute("data-scroll-locked"), null, "内层关闭保留外层滚动锁");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "外层 Sheet" }).waitFor({ state: "hidden" });

  const upload = async () => {
    const count = await page.evaluate(() => window.p1.uploads());
    await page.locator('input[type="file"]').setInputFiles({ name: "fixture.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==", "base64") });
    await page.waitForFunction(count => window.p1.uploads() === count + 1, count, { timeout: 7000 });
  };
  await upload();
  await page.getByRole("button", { name: "切换角色" }).click();
  await page.getByRole("button", { name: "切换角色" }).click();
  const fetches = await page.evaluate(() => window.p1.fetches());
  await page.evaluate(() => window.p1.finishUpload());
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => window.p1.fetches()), fetches, "ABA 请求不再读取旧角色");
  assert.equal(await page.getByText("表情包已保存", { exact: true }).count(), 0);
  await upload();
  await page.evaluate(() => window.p1.session("fixture-session-b"));
  assert.deepEqual(await page.evaluate(() => window.p1.sessionScope()),
    { backend: "https://fixture.invalid", session: "fixture-session-b" });
  await page.waitForTimeout(100);
  const afterSession = await page.evaluate(() => window.p1.fetches());
  await page.evaluate(() => window.p1.finishUpload());
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => window.p1.fetches()), afterSession, "会话变更拒绝旧结果");
  for (const boundary of ["account", "backend"]) {
    await upload();
    if (boundary === "account") await page.evaluate(() => window.p1.session("fixture-session-b", "fixture-owner-b"));
    else await page.getByRole("button", { name: "切换后端" }).click();
    await page.waitForTimeout(100);
    const count = await page.evaluate(() => window.p1.fetches());
    await page.evaluate(() => window.p1.finishUpload());
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.p1.fetches()), count, `${boundary} 变更拒绝旧后续读取`);
  }
  await upload();
  await page.evaluate(() => window.p1.failUpload());
  await page.getByText("模拟上传失败", { exact: true }).waitFor();
  assert.equal(await page.locator(".t2-toast").getAttribute("data-tone"), "error");
  await upload();
  await page.evaluate(() => window.p1.finishUpload());
  await page.getByText("表情包已保存", { exact: true }).waitFor();
  assert.equal(await page.locator(".t2-toast").getAttribute("data-tone"), "info");
  await page.locator('.t2-toast button').click();
  await upload();
  await page.getByRole("button", { name: "切换挂载" }).click();
  await page.evaluate(() => window.p1.finishUpload());
  await page.waitForTimeout(100);
  assert.equal(await page.getByText("表情包已保存", { exact: true }).count(), 0, "卸载拒绝旧反馈");

  const mobile = await setup({ width: 390, height: 844 }, true);
  await checkHitAreas(mobile, true);
  await mobile.locator("#open").click();
  const mobileDialog = mobile.getByRole("dialog", { name: "确认操作" });
  await mobileDialog.waitFor();
  await mobile.waitForTimeout(350);
  const box = await mobileDialog.boundingBox();
  assert.ok(box.x >= -1 && box.x + box.width <= 391 && box.y >= 0 && box.y + box.height <= 845);
  assert.ok(box.height <= 844 * .88 + 1, "移动端 wide 保留 88dvh 上限");
  await mobile.getByRole("combobox", { name: /国家 \/ 地区与时区/ }).focus();
  const listbox = mobile.getByRole("listbox");
  await listbox.waitFor();
  const list = await listbox.boundingBox();
  assert.ok(list.x >= 0 && list.x + list.width <= 390 && list.y >= 0 && list.y + list.height <= 845, "列表处于视口边界内");
  await mobile.getByRole("combobox", { name: /国家 \/ 地区与时区/ }).fill("新加坡");
  await mobile.getByRole("option").tap();
  assert.equal(await mobile.locator("#value").textContent(), "Asia/Singapore", "触屏提交真实时区");
  await mobile.getByRole("combobox", { name: "普通单选", exact: true }).tap();
  await mobile.getByRole("option", { name: "第二项", exact: true }).tap();
  assert.equal(await mobile.locator("#selection").textContent(), "second", "模态内单选触摸可达");
  assert.equal(await mobileDialog.isVisible(), true);
  await mobile.screenshot({ path: `${output}/mobile.png` });
  assert.deepEqual(errors, []);
  console.log("PASS: modal focus/busy/nesting/scroll lock, public select pointer/touch/Escape/Tab/disabled/standalone, timezone keyboard/value, sticker ABA/session/unmount/tones, mobile bounds");
} finally {
  await browser?.close();
  await server.close();
}
