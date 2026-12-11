import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createFixture, roleId } from "./memory-provenance.fixture.mjs";

import { pickOpenPort } from "./runtime-behavior-harness.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = process.env.T2_MEMORY_EVIDENCE_DIR || `${root}/output/playwright/memory-provenance`;
const port = await pickOpenPort();
const origin = `http://127.0.0.1:${port}`, backend = "https://memory-fixture.invalid";
await mkdir(output, { recursive: true });
const frontend = spawn("npm", ["run", "dev", "--", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
  cwd: root, env: { ...process.env, VITE_T2_BACKEND_URL: backend }, detached: true, stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
for (const stream of [frontend.stdout, frontend.stderr]) stream.on("data", chunk => { logs = (logs + chunk).slice(-3000); });
const result = { mode: "normal local /memory page; isolated synthetic HTTP fixture", checks: [], screenshots: [], toolbar: [], errors: [] };
let browser;
let page;
async function poll(check, message) {
  for (let attempt = 0; attempt < 100; attempt++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error(message);
}
try {
  await poll(async () => { try { return (await fetch(`${origin}/t2-config.json`)).ok; } catch { return false; } }, `frontend startup: ${logs}`);
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1180, height: 757 }, reducedMotion: "reduce" });
  await context.addInitScript(({ backend }) => {
    localStorage.setItem("t2_auth_session_v2", JSON.stringify({ version: 2, backendScope: backend, tokenVersion: 1,
      accessToken: "isolated-fixture-access", sessionId: "isolated-fixture-session" }));
    localStorage.setItem("theme", "light");
  }, { backend });
  const fixture = createFixture();
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === backend && url.pathname.startsWith("/api/")) return fixture.handle(route);
    if (url.origin === origin || ["data:", "blob:"].includes(url.protocol)) return route.continue();
    result.errors.push(`Unexpected request ${url.origin}${url.pathname}`);
    return route.abort();
  });
  page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", error => result.errors.push(error.message));
  await page.goto(`${origin}/memory`, { waitUntil: "domcontentloaded" });
  const search = page.getByRole("textbox", { name: "搜索记忆", exact: true });
  const showSearch = page.getByRole("button", { name: "搜索记忆", exact: true });
  const ensureSourceOpen = async () => {
    const toggle = page.getByRole("button", { name: /查看来源|收起来源/ });
    await toggle.waitFor();
    if (((await toggle.textContent()) || "").includes("查看来源")) await toggle.click();
  };
  await page.locator("[data-memory-node]").nth(11).waitFor();
  if (!(await search.isVisible())) await showSearch.click();
  await search.waitFor();
  assert.equal(new URL(page.url()).pathname, "/memory");
  assert.ok(await page.title());
  assert.equal(await page.locator("vite-error-overlay").count(), 0);
  await search.fill("unknown_tag");
  assert.equal(await page.locator("[data-memory-search-result]").count(), 12);
  assert.equal(await page.locator("[data-memory-search-result]").filter({ hasText: "unknown_tag" }).count(), 12);
  await search.fill("");
  const checkToolbar = async (width, text, state) => {
    const bounds = await page.locator(".memory-graph-stage").evaluate(stage => {
      const box = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
      const searchField = stage.querySelector(".memory-search-field");
      const visibleSearch = searchField.getClientRects().length ? searchField : stage.querySelector(".memory-search-toggle");
      return { stage: box(stage), search: box(visibleSearch), controls: box(stage.querySelector(".memory-graph-controls")) };
    });
    const gap = Math.max(bounds.controls.left - bounds.search.right, bounds.search.left - bounds.controls.right,
      bounds.controls.top - bounds.search.bottom, bounds.search.top - bounds.controls.bottom);
    result.toolbar.push({ width, textPercent: text, state, ...bounds, gap });
    assert.ok(gap >= 8, `search intersects controls at ${width}/${text}/${state}: gap=${gap}`);
    assert.ok([bounds.search, bounds.controls].every(box =>
      box.left >= bounds.stage.left && box.right <= bounds.stage.right && box.top >= bounds.stage.top && box.bottom <= bounds.stage.bottom));
  };
  const screenshot = async (name, width, text) => {
    const path = `${output}/${name}-${width}-${text}.png`;
    await page.screenshot({ path }); result.screenshots.push({ path, viewport: { width, height: 757 }, textPercent: text, data: "isolated fixture", page: "/memory" });
  };
  for (const width of [390, 800, 1180]) for (const text of [100, 200]) {
    await page.setViewportSize({ width, height: 757 });
    await page.evaluate(text => { document.documentElement.style.fontSize = `${16 * text / 100}px`; }, text);
    await poll(async () => Number(await page.locator("[data-memory-node] text").first().evaluate(el => getComputedStyle(el).fontSize.replace("px", ""))) === 14 * text / 100, "font measurement updates");
    await poll(async () => page.locator("[data-memory-node-hit]").evaluateAll(elements => {
      const boxes = elements.map(el => el.getBoundingClientRect());
      return boxes.every((a, index) => boxes.slice(index + 1).every(b => a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5));
    }), `hit rectangles overlap at ${width}/${text}`);
    await page.getByRole("button", { name: "重置视角", exact: true }).click();
    const geometry = await page.locator('[data-memory-node]').evaluateAll(nodes => nodes.map(node => {
      const box = el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
      return { id: node.getAttribute('data-node-id'), hit: box(node.querySelector('[data-memory-node-hit]')),
        text: box(node.querySelector('text')), core: box(node.querySelector('[data-memory-node-core]')) };
    }));
    await writeFile(`${output}/geometry-${width}-${text}.json`, JSON.stringify(geometry, null, 2));
    for (const node of geometry) {
      assert.ok(node.text.x >= node.hit.x - 1 && node.text.x + node.text.width <= node.hit.x + node.hit.width + 1, `text outside hit x: ${node.id}`);
      assert.ok(node.text.y >= node.hit.y - 1 && node.text.y + node.text.height <= node.hit.y + node.hit.height + 1, `text outside hit y: ${node.id}`);
    }
    await checkToolbar(width, text, "idle");
    await screenshot("graph", width, text);
    if (!(await search.isVisible())) await showSearch.click();
    await search.fill("相同前缀");
    assert.equal(await page.locator("[data-memory-search-result]").count(), 12);
    assert.ok(await page.locator("#memory-search-results").evaluate(el => el.scrollHeight > el.clientHeight));
    await poll(async () => search.evaluate(el => el === document.activeElement), "搜索框已经完成打开与聚焦");
    await search.press("ArrowDown");
    await poll(async () => page.locator("[data-memory-search-result]").first()
      .evaluate(el => el === document.activeElement), "方向键进入第一条搜索结果");
    await page.keyboard.press("End");
    const last = page.locator("[data-memory-search-result]").last();
    assert.equal(await last.evaluate(el => el === document.activeElement), true);
    assert.equal(await search.isVisible(), true);
    assert.equal(await page.locator('.memory-graph-stage').evaluate(el => el.scrollTop), 0);
    assert.ok((await last.innerText()).includes("第12条"));
    assert.equal(await last.locator("span span").first().evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await checkToolbar(width, text, "results");
    await screenshot("search", width, text);
    await page.keyboard.press("Enter");
    const close = page.getByRole("button", { name: "关闭记忆详情", exact: true });
    await page.getByRole("button", { name: "查看详情", exact: true }).click();
    await close.waitFor();
    await ensureSourceOpen();
    await page.getByText("未记录时间", { exact: true }).waitFor();
    await page.getByText("隔离来源摘录 1", { exact: true }).waitFor();
    await page.getByText("13 条来源消息", { exact: true }).waitFor();
    if (width === 1180 && text === 100) {
      await page.getByLabel("来源消息", { exact: true }).locator("li").first().scrollIntoViewIfNeeded();
      await screenshot("source-excerpts", width, text);
    }
    const body = page.getByLabel("记忆正文与来源", { exact: true });
    await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
    assert.equal(await close.isVisible(), true);
    await page.getByRole("button", { name: "加载更多来源", exact: true }).click();
    await page.getByLabel("来源消息", { exact: true }).locator("li").nth(12).waitFor();
    assert.equal(await page.getByLabel("来源消息", { exact: true }).locator("li").count(), 13);
    const firstSource = page.getByLabel("来源消息", { exact: true }).locator("li").first();
    await firstSource.getByText("展开原文", { exact: true }).click();
    await firstSource.getByText("收起原文", { exact: true }).waitFor();
    await firstSource.locator("details p").waitFor();
    await screenshot("detail", width, text);
    await close.click();
    await close.waitFor({ state: "hidden" });
    await poll(async () => page.getByRole("button", { name: "查看详情", exact: true }).evaluate(el => el === document.activeElement), "Sheet restores preview focus");
    await page.keyboard.press("Escape");
    await page.locator("[data-memory-preview]").waitFor({ state: "hidden" });
    await search.fill("");
    result.checks.push(`${width}x757/${text}%: toolbar >=8px clearance, actual measured hit rectangles, 12 complete titles, custom-tag display/raw search, scroll/End/Enter, source-message count/pagination/original/time, focus return`);
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = "16px"; });
  await page.setViewportSize({ width: 1180, height: 757 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await search.fill("未匹配标题");
  await page.getByText("没有匹配的记忆。", { exact: true }).waitFor();
  await search.fill("");
  const canvas = page.locator("[data-memory-canvas]");
  const transform = () => canvas.locator(":scope > g").getAttribute("transform");
  const beforeZoom = await transform();
  await page.getByRole("button", { name: "放大", exact: true }).click();
  await poll(async () => await transform() !== beforeZoom, "画布变焦动画更新坐标");
  const rect = await canvas.boundingBox();
  await page.mouse.move(rect.x + 15, rect.y + rect.height - 30);
  const beforePan = await transform();
  await page.mouse.down(); await page.mouse.move(rect.x + 95, rect.y + rect.height - 60, { steps: 6 }); await page.mouse.up();
  await poll(async () => await transform() !== beforePan, "拖动画布更新坐标");
  await page.getByRole("button", { name: "重置视角", exact: true }).click();
  const node = page.locator('[data-node-id="1"]');
  await node.focus(); await node.press("Enter");
  await page.getByRole("button", { name: "查看详情", exact: true }).waitFor();
  await page.getByRole("button", { name: "查看详情", exact: true }).click();
  await page.getByRole("button", { name: "关闭记忆详情", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await poll(async () => page.getByRole("button", { name: "查看详情", exact: true }).evaluate(el => el === document.activeElement), "Sheet restores preview focus");
  await page.keyboard.press("Escape");
  await poll(async () => node.evaluate(el => el === document.activeElement), "preview Esc restores node focus");
  const beforeDrag = await node.getAttribute("transform");
  const core = await node.locator('[data-memory-node-core]').boundingBox();
  await page.mouse.move(core.x + core.width / 2, core.y + core.height / 2);
  await page.mouse.down(); await page.mouse.move(core.x + core.width / 2 + 55, core.y + core.height / 2 + 35, { steps: 8 }); await page.mouse.up();
  assert.notEqual(await node.getAttribute("transform"), beforeDrag);
  assert.equal(await page.getByRole("button", { name: "关闭记忆详情", exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "查看详情", exact: true }).count(), 0);
  result.checks.push("empty search; graph zoom, pan, node drag without bubble or detail activation, reset; SVG Enter opens bubble then sheet, Escape focus return; reduced and normal motion preferences");

  fixture.state.sourceEmpty = true;
  await search.fill("第1条"); await page.locator("[data-memory-search-result]").first().click();
  await page.getByRole("button", { name: "查看详情", exact: true }).click();
  await ensureSourceOpen();
  await page.getByText("这条记忆没有登记对话来源。", { exact: true }).waitFor();
  await page.getByRole("button", { name: "关闭记忆详情", exact: true }).click();
  fixture.state.sourceEmpty = false;
  result.checks.push("empty source page differs from missing time, unavailable source and failed request");

  for (const status of [503, 404, 409]) {
    fixture.state.failure = status;
    await search.fill("第1条"); await page.locator("[data-memory-search-result]").first().click();
    await page.getByRole("button", { name: "查看详情", exact: true }).click();
    await ensureSourceOpen();
    const expected = status === 503 ? "来源请求失败，可以重试。" : status === 404 ? "来源已不存在或不再允许查看。" : "记忆记录已变化，请重新打开详情。";
    await page.getByText(expected, { exact: true }).waitFor();
    if (status === 503) { fixture.state.failure = null; await page.getByRole("button", { name: "重试来源请求", exact: true }).click(); await page.getByText("隔离来源摘录 1", { exact: true }).waitFor(); }
    await page.getByRole("button", { name: "关闭记忆详情", exact: true }).click();
  }
  fixture.state.failure = null;
  fixture.state.delay = true;
  await search.fill("第1条"); await page.locator("[data-memory-search-result]").first().click();
  await page.getByRole("button", { name: "查看详情", exact: true }).click();
  await ensureSourceOpen();
  await poll(() => fixture.state.pending.length > 0, "delayed message request");
  await page.getByRole("button", { name: "纠正记忆", exact: true }).click();
  await page.getByRole("textbox", { name: "记忆摘要", exact: true }).fill("隔离修订后的标题");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByRole("heading", { name: "隔离修订后的标题", exact: true }).waitFor();
  await page.getByRole("button", { name: "纠正记忆", exact: true }).waitFor();
  fixture.state.delay = false;
  for (const respond of fixture.state.pending.splice(0)) await respond().catch(() => {});
  assert.equal(await page.getByText("隔离来源摘录 1", { exact: true }).count(), 0);
  assert.equal(fixture.state.writes.length, 1);
  assert.deepEqual(fixture.state.writes[0].tags, ["possession", "unknown_tag"]);
  await page.getByRole("button", { name: "关闭记忆详情", exact: true }).click();
  result.checks.push("503 retry differs from 404 unavailable and 409 changed; late response after actual UI correction rejected; raw tags preserved");

  const timelineChanged = () => page.evaluate(id => {
    window.dispatchEvent(new CustomEvent("t2-world-state-changed", { detail: { roleId: id, kinds: ["timeline"] } }));
  }, roleId);
  /** @type {[number, string | null][]} */
  const remoteChanges = [[8, null], [9, "重要事实"], [10, "主动联系引用"]];
  for (const [id, setting] of remoteChanges) {
    await search.fill(`第${id}条`);
    await page.locator("[data-memory-search-result]").first().click();
    await page.getByRole("button", { name: "查看详情", exact: true }).click();
    if (setting) {
      await page.getByRole("button", { name: "记忆使用方式", exact: true }).click();
      const control = page.getByRole("switch", { name: setting, exact: true });
      const initial = await control.getAttribute("aria-checked");
      await control.click();
      await poll(async () => (await control.getAttribute("aria-checked")) !== initial && await control.isEnabled(), "memory flag saved");
      await page.getByRole("button", { name: "知道了", exact: true }).click();
    }
    const record = fixture.state.records.find(record => record.id === id);
    record.content = `另一台设备已经更正合成记忆 ${id}`;
    record.current_revision_id = `memory_revision:${id}:2`;
    await timelineChanged();
    await page.getByLabel("记忆正文与来源", { exact: true }).getByText(record.content, { exact: true }).waitFor();
    await page.getByRole("button", { name: "让 TA 忘记这件事", exact: true }).click();
    const confirmForget = page.getByRole("button", { name: "确认永久遗忘", exact: true });
    await confirmForget.waitFor();
    const writes = fixture.state.writes.length;
    fixture.state.records = fixture.state.records.filter(record => record.id !== id);
    await timelineChanged();
    await confirmForget.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "关闭记忆详情", exact: true }).waitFor({ state: "hidden" });
    assert.equal(fixture.state.writes.length, writes, "an external removal does not issue a second mutation");
  }
  result.checks.push("external corrections reach the open sheet and forgetting on another device dismisses confirmation with or without a prior usage flag");

  for (const [id, setting] of /** @type {[number, string][]} */ ([[6, "内容不正确"], [7, "使用这条记忆"]])) {
    await search.fill(`第${id}条`);
    await page.locator("[data-memory-search-result]").first().click();
    await page.getByRole("button", { name: "查看详情", exact: true }).click();
    await page.getByRole("button", { name: "记忆使用方式", exact: true }).click();
    const graphNode = page.locator(`[data-memory-node][data-node-id="${id}"]`);
    const control = page.getByRole("switch", { name: setting, exact: true });
    const initial = await control.getAttribute("aria-checked");
    await control.click();
    await graphNode.waitFor({ state: "detached" });
    await poll(async () => await control.isEnabled() && await control.getAttribute("aria-checked") !== initial, "hidden record remains reversible");
    await control.click();
    await graphNode.waitFor({ state: "attached" });
    await poll(async () => await control.isEnabled() && await control.getAttribute("aria-checked") === initial, "undo restores the same memory");
    await control.click();
    await graphNode.waitFor({ state: "detached" });
    await poll(async () => await control.isEnabled() && await control.getAttribute("aria-checked") !== initial, "second hide is committed");
    await page.getByRole("button", { name: "知道了", exact: true }).click();
    fixture.state.records = fixture.state.records.filter(record => record.id !== id);
    await timelineChanged();
    await page.getByRole("button", { name: "关闭记忆详情", exact: true }).waitFor({ state: "hidden" });
  }
  result.checks.push("marking incorrect or pausing removes the graph node, undo restores it, and later external invalidation closes the retained detail");


  fixture.state.delay = true;
  await search.fill("第2条"); await page.locator("[data-memory-search-result]").first().click();
  await page.getByRole("button", { name: "查看详情", exact: true }).click();
  await ensureSourceOpen();
  await poll(() => fixture.state.pending.length > 0, "delayed old-world request");
  fixture.state.lineage = "isolated-memory-world-b";
  fixture.state.records = fixture.state.records.map(record => ({ ...record, lineage_id: fixture.state.lineage }));
  await page.evaluate(async ({ roleId, lineage }) => {
    const modulePath = "/app/stores/chatStore.ts";
    /** @type {typeof import("../app/stores/chatStore")} */
    const { useChatStore } = await import(modulePath);
    const state = useChatStore.getState();
    useChatStore.setState({ conversationScopeByRoleId: {
      ...state.conversationScopeByRoleId, [roleId]: { chapterId: 2, lineageId: lineage, latestHistoryId: 0 },
    } });
  }, { roleId, lineage: fixture.state.lineage });
  await page.getByRole("button", { name: "关闭记忆详情", exact: true }).waitFor({ state: "hidden" });
  fixture.state.delay = false;
  for (const respond of fixture.state.pending.splice(0)) await respond().catch(() => {});
  assert.equal(await page.getByText("隔离来源摘录 1", { exact: true }).count(), 0);
  result.checks.push("late response from previous active world rejected and detail removed");
  fixture.state.empty = true;
  await page.reload();
  await page.getByText("还没有当前有效记忆", { exact: true }).waitFor();
  await screenshot("empty", 1180, 100);
  result.checks.push("empty graph; isolated UI fixture made no model calls or real writes");
  assert.deepEqual(result.errors, []);
} catch (error) {
  result.failure = error.message;
  result.geometryFailure = await page?.locator('[data-memory-node]').evaluateAll(nodes => nodes.map(node => {
    const r = node.getBoundingClientRect(), hit = node.querySelector('[data-memory-node-hit]').getBoundingClientRect();
    return { id: node.getAttribute('data-node-id'), transform: node.getAttribute('transform'), style: node.getAttribute('style'),
      rect: { x: r.x, y: r.y, width: r.width, height: r.height }, hit: { x: hit.x, y: hit.y, width: hit.width, height: hit.height },
      text: node.querySelector('text').outerHTML, core: node.querySelector('[data-memory-node-core]').outerHTML };
  })).catch(() => []);
  throw error;
} finally {
  await browser?.close();
  if (frontend.exitCode === null) {
    const stopped = once(frontend, "exit");
    process.kill(-frontend.pid, "SIGTERM");
    await stopped;
  }
  await writeFile(`${output}/result.json`, JSON.stringify(result, null, 2));
}
