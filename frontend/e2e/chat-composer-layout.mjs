import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";

import { chromium } from "playwright";

const port = 5184;
const externalBaseUrl = process.env.E2E_CHAT_COMPOSER_BASE_URL?.replace(/\/$/, "");
const baseUrl = externalBaseUrl || `http://127.0.0.1:${port}`;
const fixtureUrl = `${baseUrl}/e2e/chat-composer-layout.html`;

async function waitForFixture() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (server && server.exitCode !== null) {
      throw new Error(`Vite exited before serving the fixture (code ${server.exitCode}): ${serverOutput || "no process output"}`);
    }
    try {
      const response = await fetch(fixtureUrl);
      if (response.ok) return;
    } catch {
      // Vite is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Chat composer layout fixture did not become available: ${serverOutput || "no process output"}`);
}

async function sampleComposer(page) {
  return page.locator('textarea[aria-label="聊天输入"]').evaluate((textarea) => {
    const shell = textarea.closest("[data-multiline]");
    if (!shell) throw new Error("composer shell missing");
    const rect = textarea.getBoundingClientRect();
    const style = getComputedStyle(textarea);
    return {
      clientHeight: textarea.clientHeight,
      flex: style.flex,
      height: Math.round(rect.height),
      overflowY: style.overflowY,
      scrollHeight: textarea.scrollHeight,
      width: Math.round(rect.width),
      multiline: shell.getAttribute("data-multiline"),
    };
  });
}

async function assertMultilineContentRemainsVisibleAndScrollable(page) {
  const textarea = page.locator('textarea[aria-label="聊天输入"]');

  await textarea.fill("第一行\n第二行\n第三行");
  await page.waitForTimeout(50);
  const threeLines = await sampleComposer(page);
  assert.equal(threeLines.multiline, "true", "three explicit lines should enter multiline mode");
  assert.equal(threeLines.height, threeLines.scrollHeight, "three lines must remain fully visible");
  assert.equal(threeLines.flex, "0 0 auto", "multiline textarea must preserve its measured height");

  await textarea.fill("第一行\n第二行\n第三行\n第四行\n第五行\n第六行\n第七行\n第八行");
  await page.waitForTimeout(50);
  const eightLines = await sampleComposer(page);
  assert.equal(eightLines.overflowY, "auto", "content beyond five lines must enable internal scrolling");
  assert.ok(eightLines.scrollHeight > eightLines.clientHeight, "long input must have a scrollable overflow range");
  const scrollTop = await textarea.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return element.scrollTop;
  });
  assert.ok(scrollTop > 0, "long input must scroll to reveal its final lines");
}

async function assertStableCriticalInput(page) {
  const textarea = page.locator('textarea[aria-label="聊天输入"]');
  const before = await sampleComposer(page);
  const criticalPaste = "x".repeat(Math.ceil(before.width / 3));

  await textarea.fill(criticalPaste);
  await page.waitForTimeout(50);
  const pasted = await sampleComposer(page);
  await textarea.pressSequentially("abc");
  await page.waitForTimeout(50);
  const afterCharacters = await sampleComposer(page);

  assert.equal(pasted.width, before.width, "textarea width must not change after a multiline layout transition");
  assert.equal(afterCharacters.width, before.width, "textarea width must remain stable while typing after the paste");
  assert.notEqual(pasted.multiline, "false", "critical long text should enter multiline mode");
  assert.ok(afterCharacters.height >= pasted.height, "height must not collapse while continuing the same long input");

  await textarea.fill("short");
  await page.waitForTimeout(50);
  const restored = await sampleComposer(page);
  assert.equal(restored.multiline, "false", "deleting back to a short value restores the single-line state");
  assert.ok(restored.height <= pasted.height, "deleting restores a smaller single-line height");
}

async function assertSceneControls(page) {
  await page.getByLabel("场景模式夹具").check();
  const modeSwitch = page.getByRole("radiogroup", { name: "输入模式" });
  await modeSwitch.waitFor();
  assert.equal(await page.getByRole("radiogroup", { name: "发送内容类型" }).count(), 0);
  const speechInput = page.getByRole("textbox", { name: "聊天输入" });
  const actionInput = page.getByRole("textbox", { name: "动作输入" });
  await speechInput.waitFor();
  assert.equal(await actionInput.count(), 0);

  await modeSwitch.getByRole("radio", { name: /动作/ }).click();
  await actionInput.waitFor();
  assert.equal(await speechInput.count(), 0);
  await actionInput.fill("轻轻推开门，把茶杯放下。");

  await modeSwitch.getByRole("radio", { name: /说话/ }).click();
  await speechInput.waitFor();
  const pairedBar = page.locator(".chat-composer-paired-draft");
  await pairedBar.waitFor();
  await speechInput.fill("我回来了。");
  const pairedBox = await pairedBar.boundingBox();
  const speechBox = await speechInput.boundingBox();
  const send = await page.getByRole("button", { name: "发送", exact: true }).boundingBox();
  assert.ok(speechBox.y >= pairedBox.y + pairedBox.height, "single speech box must sit below compact paired draft bar");
  assert.ok(send.y >= speechBox.y + speechBox.height + 7, "send button must sit below input with a gap");
  assert.ok(speechBox.width >= send.x + send.width - speechBox.x, "single scene input must span full composer width");
  assert.equal(await page.getByRole("button", { name: "选择照片" }).isEnabled(), true);
  assert.equal(await page.getByRole("button", { name: "选择表情包" }).isEnabled(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "toolbar must not overflow narrow screens");
}

let serverOutput = "";
const server = externalBaseUrl
  ? null
  : spawn(process.execPath, ["./node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, VITE_T2_BACKEND_URL: "https://api.example.test" },
    detached: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
server?.stdout.on("data", (chunk) => { serverOutput += chunk; });
server?.stderr.on("data", (chunk) => { serverOutput += chunk; });
server?.on("exit", (code) => console.log(`[VITE] exited with code ${code}`));

async function stopServer() {
  if (!server || server.exitCode !== null) return;
  try {
    server.kill("SIGTERM");
    await Promise.race([once(server, "exit"), new Promise((resolve) => setTimeout(resolve, 5_000))]);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

async function runCase({ label, viewport }) {
  console.log(`[CASE] ${label}: waiting for fixture`);
  await waitForFixture();
  console.log(`[CASE] ${label}: launching browser`);
  const browser = await chromium.launch({ headless: true });
  const diagnostics = [];
  let page;
  try {
    console.log(`[CASE] ${label}: creating page`);
    page = await browser.newPage({ viewport });
    page.setDefaultTimeout(5_000);
    page.on("pageerror", (error) => diagnostics.push(`pageerror: ${error.stack || error.message}`));
    page.on("console", (message) => {
      if (message.type() === "error") diagnostics.push(`console.error: ${message.text()}`);
    });
    console.log(`[CASE] ${label}: opening fixture`);
    await page.goto(fixtureUrl, { waitUntil: "domcontentloaded" });
    console.log(`[CASE] ${label}: waiting for composer`);
    await page.locator('textarea[aria-label="聊天输入"]').waitFor();
    assert.equal(await page.getByRole("button", { name: "选择照片" }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "选择表情包" }).count(), 1);
    await assertMultilineContentRemainsVisibleAndScrollable(page);
    await assertStableCriticalInput(page);
    await assertSceneControls(page);
    console.log(`[PASS] ${label}`);
  } catch (error) {
    const html = await page?.content().catch(() => "<unavailable>");
    console.error(`[FAIL] ${label}: ${error.stack || error.message}`);
    console.error(`[DIAGNOSTICS] ${diagnostics.join("\n") || "none"}`);
    console.error(`[HTML] ${html.slice(0, 4000)}`);
    throw error;
  } finally {
    await browser.close();
  }
}

try {
  console.log("[START] chat composer layout regression checks");
  console.log(externalBaseUrl ? `[VITE] using external server ${baseUrl}` : `[VITE] spawned pid ${server.pid}`);
  for (const width of [320, 390, 1366]) await runCase({ label: `${width}px with attachments`, viewport: { width, height: 768 } });
  console.log("chat composer input sizing and attachment controls passed on mobile and desktop");
} catch (error) {
  console.error(`[RESULT] failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await stopServer();
}
