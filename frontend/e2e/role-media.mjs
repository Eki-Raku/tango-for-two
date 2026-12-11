// 独立合成浏览器验证；不用线上用户标签，不连接模型、COS 或真实业务服务。
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright";
import { resizeFourCorners } from "./role-crop-handles.mjs";
import { exerciseWorkshopRecovery } from "./workshop-recovery.mjs";
import { exerciseAvatarStatusRecovery, openMediaSection } from "./avatar-status-recovery.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = `${root}/output/playwright/role-media`;
await mkdir(output, { recursive: true });
const server = await createServer({ configFile: false, envDir: false, root, cacheDir: "output/playwright/.vite/role-media",
  optimizeDeps: { include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react-router", "radix-ui", "lucide-react", "zustand"] },
  resolve: { dedupe: ["react", "react-dom"], alias: { "~": `${root}/app` } },
  server: { host: "127.0.0.1", port: 0 }, plugins: [tailwindcss(), {
    name: "synthetic-role-media", configureServer(vite) {
      vite.middlewares.use("/t2-config.json", (_req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ backendPath: "https://synthetic.invalid" }));
      });
      vite.middlewares.use("/role-media-fixture", (_req, res) => {
        res.setHeader("Content-Type", "text/html");
        res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>合成角色媒体夹具</title><div id="root"></div><script type="module" src="/e2e/role-media.fixture.tsx"></script></html>');
      });
      vite.middlewares.use("/workshop-recovery-fixture", (_req, res) => {
        res.setHeader("Content-Type", "text/html");
        res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>合成工坊恢复夹具</title><div id="root"></div><script type="module" src="/e2e/workshop-recovery.fixture.tsx"></script></html>');
      });
    },
  }] });
let browser;
const errors = [];
try {
  await server.listen();
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {}) });
  /** @type {[string, number, number, boolean][]} */
  const profiles = [
    ["desktop", 1180, 1000, false], ["mobile", 390, 844, true], ["mobile-landscape", 896, 376, true],
  ];
  for (const [profile, width, height, mobile] of profiles) {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: mobile, isMobile: mobile });
    page.setDefaultTimeout(8000);
    page.on("pageerror", error => { errors.push(error.message); console.error(error.stack); });
    await page.route("https://**", route => route.abort());
    const url = `${server.resolvedUrls.local[0]}role-media-fixture`;
    await page.goto(url);
    await page.getByLabel("角色名称", { exact: true }).waitFor();
    const notch = await page.locator(".chat-role-notch").evaluate(node => {
      const name = node.querySelector(".chat-role-notch-name"), status = node.querySelector('.chat-role-activity [role="status"]');
      return { nameWidth: name.getBoundingClientRect().width, nameClipped: name.scrollWidth > name.clientWidth,
        right: node.getBoundingClientRect().right, status: status.textContent };
    });
    assert.ok(notch.nameWidth > 35 && !notch.nameClipped && notch.right <= width, JSON.stringify(notch));
    assert.equal(notch.status, "忙碌");
    const activity = page.getByRole("button", { name: "芙莉莲，忙碌，查看近况与日程" });
    await activity.click();
    await page.getByText(/^正在进镇，去冒险者公会处理委托/).waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await page.getByRole("tabpanel", { name: "基本信息", exact: true }).isVisible());
    assert.equal(await page.getByRole("region", { name: "角色图片" }).count(), 0);
    await page.screenshot({ path: `${output}/${profile}-core.png`, fullPage: true });
    assert.equal(await page.getByRole("button", { name: "上传外貌参考图", exact: true }).count(), 0);
    assert.equal(await page.getByText("外貌与气质", { exact: true }).count(), 0);
    await page.getByLabel("角色名称", { exact: true }).fill("");
    await page.getByText("请填写角色名称", { exact: true }).waitFor();
    assert.equal(await page.getByLabel("角色名称", { exact: true }).getAttribute("aria-invalid"), "true");
    await page.getByLabel("角色名称", { exact: true }).fill("合成角色 1");
    await openMediaSection(page);
    await page.getByRole("button", { name: "生成图片", exact: true }).click();
    await page.getByRole("dialog", { name: "生成角色图片" }).waitFor();
    await page.getByRole("button", { name: "上传外貌参考图", exact: true }).waitFor();
    await page.getByRole("button", { name: "开始生成", exact: true }).click();
    await page.getByText("头像任务已排队", { exact: true }).first().waitFor();
    assert.equal(await page.getByRole("button", { name: "后台处理中…", exact: true }).isEnabled(), false,
      "queued generation disables another generation request");
    assert.equal(await page.getByRole("button", { name: "上传外貌参考图", exact: true }).isEnabled(), false);
    await page.evaluate(() => window.roleMedia.setPaused(true));
    await page.getByRole("button", { name: "生成已暂停", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "生成已暂停", exact: true }).isEnabled(), false);
    await page.getByText("自动生成已暂停，任务和图片保留，恢复后继续", { exact: true }).first().waitFor();
    assert.equal((await page.evaluate(() => window.roleMedia.jobs())).length, 1, "暂停不创建新任务或丢弃队列");
    await page.screenshot({ path: `${output}/${profile}-paused.png`, fullPage: true });
    await page.evaluate(() => window.roleMedia.setPaused(false));
    await page.getByRole("button", { name: "后台处理中…", exact: true }).waitFor();
    await page.getByRole("button", { name: "关闭弹窗", exact: true }).click();
    await page.getByRole("button", { name: "离开编辑", exact: true }).click();
    await page.evaluate(() => window.roleMedia.finish());
    assert.equal((await page.evaluate(() => window.roleMedia.jobs()))[0].state, "succeeded");
    await page.waitForFunction(() => window.roleMedia.currentRevision() === 1);
    await page.reload();
    await openMediaSection(page);
    await page.getByText("头像已自动应用", { exact: true }).waitFor();
    assert.equal(await page.getByRole("dialog").count(), 0, "成功不弹出裁剪");
    await page.getByRole("button", { name: "调整裁剪", exact: true }).click();
    await page.getByRole("dialog", { name: "第 1 步：裁剪半身像" }).waitFor();
    assert.equal((await page.evaluate(() => window.roleMedia.downloads())).at(-1), "https://synthetic.invalid/api/assets/synthetic-original");
    await resizeFourCorners(page, mobile, true);
    await page.getByRole("button", { name: "取消", exact: true }).click();
    assert.equal((await page.evaluate(() => window.roleMedia.uploads())).length, 0, "自愿重裁取消不上传");
    await page.evaluate(() => window.roleMedia.setDownloadMode("pending"));
    const beforeDownload = (await page.evaluate(() => window.roleMedia.downloads())).length;
    await page.getByRole("button", { name: "调整裁剪", exact: true }).click();
    assert.equal(await page.getByRole("button", { name: "正在载入原图…", exact: true }).isEnabled(), false);
    await page.waitForFunction(count => window.roleMedia.downloads().length === count, beforeDownload + 1);
    await page.evaluate(() => { window.roleMedia.setDownloadMode("fail"); window.roleMedia.settleDownload(); });
    await page.getByRole("alert").filter({ hasText: "请重试载入原图" }).waitFor();
    await page.evaluate(() => window.roleMedia.setDownloadMode("ready"));
    await page.getByRole("button", { name: "调整裁剪", exact: true }).click();
    await page.getByRole("dialog", { name: "第 1 步：裁剪半身像" }).waitFor();
    await resizeFourCorners(page, mobile);
    const next = page.getByRole("button", { name: "下一步：裁剪头像", exact: true });
    const nextBox = await next.boundingBox();
    assert.ok(nextBox && nextBox.y >= 0 && nextBox.y + nextBox.height <= height, profile);
    await next.click();
    const avatarCrop = page.getByRole("dialog", { name: "第 2 步：裁剪头像" });
    await avatarCrop.waitFor();
    await resizeFourCorners(page, mobile);
    const saveBox = await avatarCrop.getByRole("button", { name: "保存两张图片", exact: true }).boundingBox();
    assert.ok(saveBox && saveBox.y >= 0 && saveBox.y + saveBox.height <= height, profile);
    const savedSelection = await avatarCrop.locator(".ReactCrop__crop-selection").getAttribute("style");
    await page.evaluate(() => window.roleMedia.failNextCrop());
    await avatarCrop.getByRole("button", { name: "保存两张图片", exact: true }).click();
    await avatarCrop.getByText(/模拟两张图片保存失败/).waitFor();
    assert.equal(await avatarCrop.locator(".ReactCrop__crop-selection").getAttribute("style"), savedSelection);
    assert.equal(await page.evaluate(() => window.roleMedia.currentRevision()), 1);
    await page.screenshot({ path: `${output}/${profile}-manual-crop.png`, fullPage: true });
    await avatarCrop.getByRole("button", { name: "保存两张图片", exact: true }).click();
    await avatarCrop.waitFor({ state: "hidden" });
    await page.waitForFunction(() => window.roleMedia.currentRevision() === 2);
    const uploads = await page.evaluate(() => window.roleMedia.uploads());
    assert.equal(uploads.length, 2);
    assert.equal(uploads[0].options.originalAssetId, "synthetic-original");
    assert.equal(uploads[1].options.operationId, uploads[0].options.operationId);
    assert.deepEqual(await page.evaluate(() => window.roleMedia.exportedCrops()), [
      { width: 480, height: 680, opaque: true, middle: [64, 100, 112, 255] },
      { width: 480, height: 480, opaque: true, middle: [64, 100, 112, 255] },
    ]);
    await page.reload();
    await openMediaSection(page);
    await page.waitForFunction(() => window.roleMedia.currentRevision() === 2);
    await page.getByRole("button", { name: "调整裁剪", exact: true }).waitFor();
    const chooserPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "上传图片", exact: true }).click();
    const chooser = await chooserPromise;
    // 文件选择期间角色切换：P2 的打开时归属禁止旧选择串回。
    await page.getByRole("button", { name: "切换角色", exact: true }).evaluate(button => {
      if (!(button instanceof HTMLButtonElement)) throw new Error("找不到切换角色按钮");
      button.click();
    });
    const png = await page.evaluate(() => window.roleMedia.image());
    await chooser.setFiles({ name: "synthetic.png", mimeType: "image/png", buffer: Buffer.from(png.split(",")[1], "base64") });
    assert.equal(await page.getByRole("dialog").count(), 0);
    assert.equal(await page.getByLabel("角色名称", { exact: true }).inputValue(), "合成角色 2");
    assert.equal(await page.getByText("头像已自动应用", { exact: true }).count(), 0, "角色 1 任务不能进入角色 2");
    await page.getByRole("button", { name: "切换账号", exact: true }).click();
    assert.equal(await page.getByText("头像已自动应用", { exact: true }).count(), 0, "旧账号任务不可串回");
    await openMediaSection(page);
    await page.evaluate(() => window.roleMedia.setPaused(true));
    await page.getByRole("button", { name: "生成图片", exact: true }).click();
    await page.getByRole("button", { name: "开始生成", exact: true }).click();
    await page.getByRole("dialog", { name: "生成角色图片" }).getByText("头像自动生成暂时关闭，请稍后重试；已有任务和图片已保留，仍可手动上传或从原图调整", { exact: true }).waitFor();
    assert.equal((await page.evaluate(() => window.roleMedia.jobs())).length, 1, "无任务角色收到503后不产生伪排队状态");
    await page.getByRole("button", { name: "关闭弹窗", exact: true }).click();
    await page.screenshot({ path: `${output}/${profile}.png`, fullPage: true });
    await page.close();
  }
  await exerciseAvatarStatusRecovery(browser, server.resolvedUrls.local[0], output);
  await exerciseWorkshopRecovery(browser, server.resolvedUrls.local[0], output);
  assert.deepEqual(errors, []);
  console.log("PASS: desktop/mobile layout preserves names and status, required-name feedback, original load/failure/retry, two-step recrop and saved media after reload; existing media and ownership regressions pass; all synthetic.");
} finally {
  if (browser) await browser.close();
  await server.close();
}
