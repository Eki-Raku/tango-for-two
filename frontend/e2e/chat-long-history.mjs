import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { accountId, createChatRetryFixture, lineage, roleId } from "./chat-connection-retry.fixture.mjs";
import { pickOpenPort, startPreview, stopVite, waitFor, waitForPreviewBuild } from "./runtime-behavior-harness.mjs";

const output = fileURLToPath(new URL("../output/playwright/chat-long-history/", import.meta.url));
await mkdir(output, { recursive: true });
const backend = "http://127.0.0.1:55445";
const port = await pickOpenPort();
const origin = `http://127.0.0.1:${port}`;
const preview = startPreview(port, process.env.T2_HISTORY_BUILD_DIR || "build-game-app/client");
const anchorMatrix = process.argv.includes("--anchors");
const fixture = createChatRetryFixture({ failProfile: false, unavailableQuote: 120, historyRows: Array.from({ length: 120 }, (_, index) => ({
  id: index + 1, chapter_id: 1, role: index % 2 ? "assistant" : "user",
  message: `隔离旧记录 ${index + 1}` + (anchorMatrix ? "，跨行阅读位置".repeat(index % 13) : ""),
  timestamp: 1700000000 + index,
})) });
/** @param {import("playwright").Page} page @param {number} scrollOffset */
async function checkReadingAnchor(page, scrollOffset) {
  const firstRead = await page.locator("[data-message-id]").first().getAttribute("data-message-id");
  const earlier = page.getByRole("button", { name: "更早的对话", exact: true });
  const scroller = page.locator(".chat-transcript");
  await page.waitForFunction(() => {
    const element = document.querySelector(".chat-transcript");
    return element.scrollHeight - element.clientHeight - element.scrollTop <= 2;
  });
  await scroller.evaluate((element, offset) => { element.scrollTop = offset; }, scrollOffset);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.ok(Math.abs(await scroller.evaluate(el => el.scrollTop) - scrollOffset) <= 2, "聊天区必须实际滚到指定位置");
  const anchor = await scroller.evaluate(element => {
    const top = element.getBoundingClientRect().top;
    const row = [...element.querySelectorAll("[data-message-id]")].find(item => item.getBoundingClientRect().top >= top);
    if (!row || row.getBoundingClientRect().top >= element.getBoundingClientRect().bottom) throw new Error("当前视口没有可读消息");
    return { id: row.getAttribute("data-message-id"), top: row.getBoundingClientRect().top };
  });
  // Click the existing control without Playwright scrolling the viewport to it first.
  await earlier.evaluate(element => {
    if (!(element instanceof HTMLButtonElement)) throw new Error("找不到历史消息按钮");
    element.click();
  });
  await page.waitForFunction(id => Number(document.querySelector("[data-message-id]").getAttribute("data-message-id")) < Number(id), firstRead);
  await page.waitForFunction(({ id, top }) =>
    Math.abs(document.querySelector(`[data-message-id="${id}"]`).getBoundingClientRect().top - top) <= 2, anchor, { timeout: 4000 })
    .catch(async error => {
      const after = await page.locator(`[data-message-id="${anchor.id}"]`).evaluate(element => ({
        top: element.getBoundingClientRect().top, scroll: element.closest(".chat-transcript").scrollTop,
      }));
      throw new Error(JSON.stringify({ scrollOffset, viewport: page.viewportSize(), expected: anchor, after }), { cause: error });
    });
  // 布局稳定后再量一次，避免把翻页过程中的短暂对齐当成通过。
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const settledTop = await page.locator(`[data-message-id="${anchor.id}"]`).evaluate(row => row.getBoundingClientRect().top);
  assert.ok(Math.abs(settledTop - anchor.top) <= 2, `消息 ${anchor.id} 翻页后从 ${anchor.top} 移到了 ${settledTop}`);
  return { ...anchor, shift: Math.abs(settledTop - anchor.top) };
}

/** @type {import("playwright").Browser | undefined} */
let browser;
/** @type {import("playwright").Page | undefined} */
let failurePage;
async function run() {
  await waitForPreviewBuild(origin, preview);
  const instance = await chromium.launch({ headless: true });
  browser = instance;
  const context = await instance.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  await context.addInitScript(({ backendPath }) => {
    localStorage.setItem("t2_auth_session_v2", JSON.stringify({ version: 2, backendScope: backendPath, tokenVersion: 1,
      accessToken: "isolated-long-history", sessionId: "long-history-session" }));
  }, { backendPath: backend });
  const escaped = [];
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && url.pathname === "/t2-config.json") return route.fulfill({ json: { backendPath: backend } });
    if (url.origin === backend && url.pathname.startsWith("/api/")) return fixture.handle(route);
    if (url.origin === origin || ["data:", "blob:"].includes(url.protocol)) return route.continue();
    escaped.push(url.origin);
    return route.abort();
  });
  const page = await context.newPage();
  failurePage = page;
  page.setDefaultTimeout(12_000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${origin}/chat`, { waitUntil: "domcontentloaded" });
  if (anchorMatrix) {
    const shifts = [];
    for (const width of [390, 768, 1180]) {
      await page.setViewportSize({ width, height: 844 });
      for (const offset of [90, 180, 360]) {
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.locator('[data-message-id="120"]').waitFor();
        const { shift } = await checkReadingAnchor(page, offset);
        shifts.push(shift);
      }
    }
    assert.deepEqual(escaped, []);
    assert.deepEqual(errors, []);
    console.log(`三种宽度、三个阅读位置下，翻页后同一条消息的最大偏移为 ${Math.max(...shifts)} 像素。`);
    return;
  }
  const oldest = page.locator('[data-message-id="1"]');
  await page.locator('[data-message-id="120"]').waitFor();
  const earlier = page.getByRole("button", { name: "更早的对话", exact: true });
  const anchor = await checkReadingAnchor(page, 180);
  for (let attempt = 0; attempt < 8 && !(await oldest.count()); attempt++) {
    const count = await page.locator("[data-message-id]").count();
    await earlier.click();
    await page.waitForFunction(previous => document.querySelectorAll("[data-message-id]").length > previous, count);
  }
  assert.equal(await oldest.count(), 1, "earlier history is loaded through the visible control");
  const transcript = page.locator("[data-chat-transcript]");
  const announcement = page.locator("[data-chat-delivery-announcement]");
  assert.equal(await announcement.textContent(), "", "pagination is silent");
  assert.equal(await transcript.getAttribute("aria-live"), null);
  const tabStop = transcript.locator('[tabindex="0"]');
  assert.equal(await tabStop.count(), 1);
  await tabStop.focus();
  await page.keyboard.press("Home");
  assert.equal(await tabStop.getAttribute("data-message-id"), "1");
  await page.keyboard.press("ArrowDown");
  assert.equal(await tabStop.getAttribute("data-message-id"), "2");
  await page.keyboard.press("Enter");
  assert.equal(await page.locator(":focus").getAttribute("data-chat-row-action"), "true");
  await page.keyboard.press("Escape");
  assert.equal(await tabStop.count(), 1);
  assert.equal(await page.locator(":focus").getAttribute("data-message-id"), "2");
  await page.keyboard.press("Shift+F10");
  const actions = page.getByRole("dialog", { name: "消息操作" });
  await actions.waitFor();
  await page.keyboard.press("Escape");
  await actions.waitFor({ state: "hidden" });
  const input = page.getByRole("textbox", { name: "聊天输入" });
  await input.focus();
  await page.waitForFunction(() => [...document.querySelectorAll('[data-render-window="true"] .chat-message-interaction')].some(node =>
    !node.checkVisibility({ contentVisibilityAuto: true })));
  // 合成账号没有头像图。等所有已加载消息显示默认头像，再单独观察输入造成的变化。
  await page.waitForFunction(() => {
    const avatars = document.querySelectorAll(".chat-message-log [data-chat-avatar]");
    return avatars.length > 0 && Array.from(avatars).every(node => node.querySelector('[data-slot="avatar-fallback"]'));
  });
  await page.evaluate(() => {
    const log = document.querySelector(".chat-message-log");
    window.chatMutationCount = 0;
    new MutationObserver(records => { window.chatMutationCount += records.length; }).observe(log, {
      childList: true, subtree: true, characterData: true,
    });
  });
  const baseline = fixture.state.historyQueries.length;
  await input.fill("输入法候选词");
  await input.dispatchEvent("keydown", { key: "Enter", code: "Enter", keyCode: 229, isComposing: true, bubbles: true });
  assert.equal(await input.inputValue(), "输入法候选词");
  assert.equal(fixture.state.sends.length, 0);
  assert.equal(fixture.state.rejectedQuotes.length, 0);
  await input.clear();
  await input.pressSequentially("send a new isolated message");
  assert.equal(await page.evaluate(() => window.chatMutationCount), 0, "typing leaves transcript DOM intact");
  await page.locator('[data-message-id="120"] article').click({ button: "right" });
  await actions.getByRole("button", { name: "引用回复", exact: true }).click();
  const removeQuote = page.getByRole("button", { name: "取消引用", exact: true });
  await removeQuote.waitFor();
  const send = page.getByRole("button", { name: "发送", exact: true });
  await send.click();
  await page.getByText("引用的消息已不可用，请重新发送", { exact: true }).waitFor();
  await removeQuote.waitFor({ state: "detached" });
  assert.equal(await input.inputValue(), "send a new isolated message");
  assert.equal(fixture.state.rejectedQuotes.length, 1);
  assert.equal(fixture.state.sends.length, 0, "失效引用不自动重发");
  assert.equal(await page.locator("[data-message-id]").count(), 120, "失败的引用不留在对话中");
  await send.click();
  await page.locator('[data-message-id="121"]').waitFor();
  await waitFor(() => fixture.state.historyQueries.slice(baseline).some(query => query.after_id > 0), "history reconciles after sending");
  assert.equal(await oldest.count(), 1, "the earliest loaded row still exists after sending");
  assert.equal(await input.inputValue(), "");
  const afterSend = fixture.state.historyQueries.slice(baseline);
  assert.ok(afterSend.some(query => query.after_id > 0));
  assert.ok(afterSend.every(query => query.after_id > 0), "sending reconciles from the loaded tail");
  assert.equal(fixture.state.sends.length, 1);
  assert.equal(new Set(await page.locator("[data-message-id]").evaluateAll(nodes => nodes.map(node => node.dataset.messageId))).size, 121);
  const delivery = (historyId, owner, content) => ({ schema_version: 2, event_type: "humanized_reply_part", event_id: `isolated-live-${historyId}`,
    occurred_at: Date.now(), account_id: owner, payload: { role_id: roleId, chapter_id: 1, lineage_id: lineage,
      history_id: historyId, job_id: 121, part_index: 0, part_count: 1, content } });
  fixture.state.liveFrames.push(delivery(123, "another-account", "其他账号的回复"), delivery(124, undefined, "没有账号的回复"),
    delivery(122, accountId, "隔离实时回复"));
  await page.locator('[data-message-id="122"]').waitFor({ state: "attached" });
  await announcement.getByText(/发来 1 条新消息/).waitFor({ state: "attached" });
  assert.equal(await page.locator('[data-message-id="123"], [data-message-id="124"]').count(), 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(escaped, []);
  await page.screenshot({ path: `${output}history-retained.png`, animations: "disabled" });
  await writeFile(`${output}result.json`, JSON.stringify({ status: "passed", retainedRows: 121, afterSend,
    readingAnchor: anchor.id, composingEnterKeptDraft: true, rejectedQuotes: 1, keyboardNavigation: true, liveAnnouncement: true }, null, 2));
  console.log("390 像素聊天页通过输入法确认、失效引用后手动重发、历史阅读位置、增量对账、键盘浏览与新消息播报检查。");
}

try {
  await run();
} catch (error) {
  await failurePage?.screenshot({ path: `${output}failure.png`, timeout: 3_000 }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await stopVite(preview);
}
