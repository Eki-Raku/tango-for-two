import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { buildFrontendForPreview, pickOpenPort, startPreview, stopVite, waitFor, waitForPreviewBuild } from "./runtime-behavior-harness.mjs";

// 正常生产路由 + 合成 HTTP；不直接挂载组件、注入 store 或调用真实服务。
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUT = process.env.T2_ROLE_LABELS_EVIDENCE_DIR || `${ROOT}/output/playwright/role-labels/browser`;
const ROLE = 101, LINEAGE = "synthetic-role-labels-world";
const BUSY = "正在图书馆整理漫长旅途中收集的魔法典籍，可能晚一点看到你的消息";
const LONG_NAME = "芙莉莲与漫长旅途中的魔法书收藏者";
// 类型/原始 tags 对应只读历史元数据，标题/正文/ID 均为合成。429 是已被替代的旧修订兼容投影。
const records = [
  { id: 501, memory_type: "short_term", memory_kind: "fact", title: "合成短期身份记录", tags: ["identity"] },
  { id: 502, memory_type: "long_term", memory_kind: "fact", title: "合成长期身份记录", tags: ["identity"] },
  { id: 503, memory_type: "long_term", memory_kind: "preference", title: "合成旧修订偏好身份记录", tags: ["preference", "identity"] },
  { id: 504, memory_type: "long_term", memory_kind: "fact", title: "合成未知标签记录", tags: ["workshop", "unknown_tag"] },
].map(record => ({ ...record, summary: record.title, role_id: ROLE, lineage_id: LINEAGE, current_revision_id: `memory_revision:${record.id}:1`,
  content: "这是独立合成记忆，只用于展示与搜索验证。", importance: 0.6, created_at: "2026-10-13T00:00:00Z" }));
let state, backend, preview, browser, activePage, caseName, failure;
const scenarios = [], screenshots = [], geometry = [], errors = [], blockedExternal = [], caseErrors = [];
const FILTER = process.env.T2_ROLE_LABELS_CASE || "";
const sourcePaths = ["app/pages/Chat/ChatView.tsx", "app/components/layout/ChatRoleNotch.tsx", "app/components/layout/MainLayout.tsx",
  "app/styles/t2/pages.css", "app/styles/components-workshop-parts/progress-and-role-status.css",
  "app/features/memory/memoryTagPresentation.ts", "app/features/memory/MemoryDetailSheet.tsx",
  "app/features/memory/memoryGraphModel.ts", "app/components/navigation/CompanionNavigation.tsx",
  "app/styles/t2/companion-layout.css", "e2e/role-labels-evidence.mjs"];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function reset(name) { state = { name, busy: BUSY, lifeDelayMs: 0, lifeExpanded: false, requests: [], unexpected: [], mutations: [], originalRecords: JSON.stringify(records) }; }
function respond(res, data, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, X-T2-Device-Id", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" });
  res.end(JSON.stringify({ code: status, msg: "isolated synthetic fixture", data }));
}
async function startBackend() {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost"), path = url.pathname, method = req.method;
    if (method === "OPTIONS") return respond(res, null, 204);
    state.requests.push({ method, path, query: url.search });
    if (method !== "GET" && !(method === "POST" && ["/api/system/config", "/api/role/detail", "/api/chat/history", "/api/memory/dashboard", "/api/chat/active-reply"].includes(path))) {
      state.mutations.push({ method, path }); return respond(res, null, 403);
    }
    if (path === "/api/auth/profile") return respond(res, { user_id: "synthetic-role-labels-owner", user_name: "合成界面核验账号",
      role: "user", permissions: ["app.chat"], is_active: true, account_status: "active",
      user_timezone: "Asia/Singapore", display_timezone: "Asia/Singapore", avatar_url: "" });
    if (path === "/api/access/me") return respond(res, { permissions: ["chat.view", "memories.view", "events.view",
      "roles.view", "profile.view", "memories.manage"], menus: [] });
    if (path === "/api/system/config") return respond(res, { role_id: ROLE, role_name: state.name,
      companion_name: "你", theme: "light", theme_accent: "graphite", avatar_url: "", chat_background_url: "" });
    if (path === "/api/auth/context") return respond(res, { authenticated: true, anonymous: false, mode: "remote", user: null });
    if (path === "/api/auth/sessions") return respond(res, []);
    if (path === "/api/role/list") return respond(res, [{ role_id: ROLE, role_name: state.name }]);
    if (path === "/api/role/detail") return respond(res, { role_id: ROLE, role_name: state.name, role_background: "合成设定",
      role_appearance: "", companion_name: "你", world_setting: "独立测试世界", event_deltas: [], base_point: {} });
    if (path === "/api/chat/chapters") { const active = { id: 11, role_id: ROLE, title: "合成世界", lineage_id: LINEAGE,
      status: "active", is_active: true, is_read_only: false, message_count: 0 }; return respond(res, { active, chapters: [active] }); }
    if (path === "/api/chat/history") return respond(res, []);
    if (path === "/api/chat/active-reply") return respond(res, { phase: "idle", job_id: null, role_id: ROLE, chapter_id: 11, lineage_id: LINEAGE, source_message_ids: [], input_revision: 1, part_count: 0, published_parts: 0 });
    if (path === "/api/chat/unread-summary") return respond(res, [{ role_id: ROLE, chapter_id: 11, lineage_id: LINEAGE,
      latest_visible_history_id: null, last_read_history_id: null, unread_count: 0 }]);
    if (path === "/api/features/availability") return respond(res, { schema_version: 1, features: { voice: false,
      public_role_gallery: false, sticker_auto_acquisition: false, platform_model_details: false, browser_web_push: false } });
    if (path === "/api/voice/settings") return respond(res, { configured: false, available_languages: ["auto"], input_language: "auto", local_fallback_enabled: false });
    if (["/api/role/101/voice", "/api/character/101/bond"].includes(path)) return respond(res, null);
    if (path === "/api/role/101/stickers" || path === "/api/role/avatar/generate/status") return respond(res, []);
    if (path === "/api/character/101/life-snapshot") { if (state.lifeDelayMs) await pause(state.lifeDelayMs); return respond(res, { role_id: ROLE, role_local_time: "2026-10-13T08:00:00+08:00",
      presence_state: "occupied", current_activity: state.busy, current_activity_until: null, current_concern: null,
      latest_episode_summary: null, next_life_anchor: null, relationship_stage: "acquaintance", life_activity: state.lifeExpanded ? { activity_key: "synthetic-reading", title: "合成连续阅读", description: null, status: "active", current_step: { seq: 1, title: "合成整理笔记与准备下一段阅读", detail: null, plan_date: "2026-10-13", plan_window_start: "08:00", plan_window_end: "09:00", status: "claimed", outcome: null, result_summary: null, processed_local_date: null, processed_local_time: null }, latest_result: null, next_step: { title: "合成继续阅读", plan_date: "2026-10-13", window_start: "09:00", window_end: "10:00" } } : null,
      freshness: { status: "fresh", as_of: null, age_seconds: null }, provenance: [] }); }
    if (path === "/api/proactive/preferences") return respond(res, { push_preview_level: "off" });
    if (path === "/api/notifications/privacy") return respond(res, { push_preview_level: "off" });
    if (path === "/api/proactive/status") return respond(res, { role_id: ROLE, kind: "blocked", label: state.busy });
    if (path === "/api/relationship/policy") return respond(res, { relationship_policy: {}, relationship_summary: { text: "" },
      relationship_health: { status: "ok", blockers: [], warnings: [] }, allow_intimate_relationship: false, intimacy_setting_locked: false });
    if (path === "/api/memory/dashboard") return respond(res, { long_term: records.filter(record => record.memory_type === "long_term"),
      short_term: records.filter(record => record.memory_type === "short_term"), diary: [], persona: {}, relationship_state: {},
      stats: { long_term_count: 3, short_term_count: 1, diary_count: 0 } });
    if (/\/api\/memory\/entry\/\d+\/provenance$/.test(path)) return respond(res, { source_summary: { conversation_sources: [], memory_sources: [] }, audits: [] });
    if (path === "/api/events/stream") { res.writeHead(200, { "Content-Type": "text/event-stream", "Access-Control-Allow-Origin": "*" });
      res.write(": isolated role labels fixture\n\n"); return; }
    state.unexpected.push({ method, path }); return respond(res, null, 404);
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { server, origin: `http://127.0.0.1:${address.port}` };
}
async function settle(page) {
  await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
  await pause(550); // 正常入场及场景切换完成后再记录可见布局。
}
async function screenshot(page, suffix) {
  await settle(page); const path = `${OUT}/${caseName}-${suffix}.png`;
  await page.screenshot({ path, animations: "disabled" }); screenshots.push(path);
}
async function gotoScene(page, label, path, width) {
  await page.getByRole("navigation", { name: "主导航", exact: true }).getByRole("link", { name: label }).click();
  await waitFor(() => new URL(page.url()).pathname === path, `normal navigation to ${path}`); await settle(page);
}
async function assertChat(page, width, suffix) {
  const notch = page.locator(".chat-role-notch");
  await waitFor(async () => await notch.getAttribute("data-role-connected") === "true", "remote config connected");
  await waitFor(async () => await notch.getAttribute("data-role-status-kind") === "blocked", "HTTP status reaches store and shell");
  assert.equal(await page.locator(".chat-role-notch-name").textContent(), state.name);
  assert.equal(await page.locator(".chat-role-notch-status-label").count(), 0);
  assert.equal(await notch.locator(".chat-role-notch-name").getAttribute("title"), state.name);
  await screenshot(page, suffix);
  const layout = await page.evaluate(() => {
    const box = element => { const r = element.getBoundingClientRect(), css = getComputedStyle(element);
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height,
        clientWidth: element.clientWidth, scrollWidth: element.scrollWidth, fontSize: parseFloat(css.fontSize), opacity: css.opacity,
        overflow: css.overflow, textOverflow: css.textOverflow, text: element.textContent?.trim() }; };
    const visible = selector => [...document.querySelectorAll(selector)].filter(element => {
      const r = element.getBoundingClientRect(), css = getComputedStyle(element);
      return r.width > 0 && r.height > 0 && css.display !== "none" && css.visibility !== "hidden";
    }).map(box);
    return { notch: box(document.querySelector(".chat-role-notch")), name: box(document.querySelector(".chat-role-notch-name")),
      nav: visible(".companion-edge-rail, .companion-menu-trigger, .companion-actions > *"),
      overflow: document.documentElement.scrollWidth > innerWidth + 1 };
  });
  geometry.push({ case: caseName, width, suffix, ...layout });
  assert.equal(layout.overflow, false, "normal chat fits viewport");
  assert.ok(layout.notch.left >= -1 && layout.notch.right <= width + 1, "notch stays in viewport");
  if (state.name === "芙莉莲") assert.ok(layout.name.scrollWidth <= layout.name.clientWidth + 1, "short role name is complete");
  const overlap = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
  for (const neighbor of layout.nav) assert.equal(overlap(layout.notch, neighbor), false, "notch does not cover navigation/profile");
  assert.ok(state.requests.some(request => request.method === "GET" && request.path === "/api/proactive/status"), "normal status request occurred");
}
async function runCase(name, width, work) {
  if (FILTER && name !== FILTER) return;
  caseName = name; reset(name.includes("long") ? LONG_NAME : "芙莉莲"); let context;
  try {
    context = await browser.newContext({ viewport: { width, height: 844 }, reducedMotion: "no-preference" });
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if ([preview.origin, backend.origin].includes(url.origin) || ["data:", "blob:", "about:"].includes(url.protocol)) return route.continue();
      blockedExternal.push({ case: caseName, url: `${url.origin}${url.pathname}` }); return route.abort("blockedbyclient");
    });
    await context.addInitScript(({ backendScope }) => localStorage.setItem("t2_auth_session_v2", JSON.stringify({ version: 2,
      backendScope, tokenVersion: 1, accessToken: "synthetic-label-access",
      sessionId: "synthetic-label-session" })), { backendScope: backend.origin });
    const page = await context.newPage(); activePage = page; page.setDefaultTimeout(15000);
    page.on("pageerror", error => errors.push({ case: caseName, error: error.message })); await work(page);
    assert.deepEqual(state.unexpected, [], "every request has an explicit fixture"); assert.deepEqual(state.mutations, [], "no mutation request");
    assert.equal(JSON.stringify(records), state.originalRecords, "raw fixture records remain identical");
    scenarios.push({ name, width, status: "passed", requests: state.requests, mutations: state.mutations, unexpected: state.unexpected });
  } catch (error) {
    await activePage?.screenshot({ path: `${OUT}/${caseName}-failure.png` }).catch(() => {});
    scenarios.push({ name, width, status: "failed", requests: state.requests, mutations: state.mutations, unexpected: state.unexpected, error: error.stack || error.message });
    caseErrors.push({ name, error: error.message });
  } finally { await context?.close(); activePage = null; }
}
async function chatScenario(page, width) {
  await page.goto(`${preview.origin}/chat`, { waitUntil: "domcontentloaded" }); await assertChat(page, width, "initial");
  await page.reload({ waitUntil: "domcontentloaded" }); await assertChat(page, width, "reloaded");
  await gotoScene(page, "记忆与日记", "/memory", width); await openSearch(page);
  await gotoScene(page, "联络", "/chat", width); await assertChat(page, width, "returned");
}
async function openSearch(page) {
  const search = page.getByRole("textbox", { name: "搜索记忆", exact: true });
  await search.or(page.getByRole("button", { name: "搜索记忆", exact: true })).first().waitFor();
  if (!(await search.isVisible())) await page.getByRole("button", { name: "搜索记忆", exact: true }).click();
  return search;
}
async function memoryScenario(page) {
  await page.goto(`${preview.origin}/memory`, { waitUntil: "domcontentloaded" });
  const search = await openSearch(page);
  await page.locator('[data-node-id="502"]').waitFor(); await settle(page);
  const detail = page.getByRole("dialog");
  const open = async title => {
    await page.locator("[data-memory-search-result]").filter({ hasText: title }).click();
    await page.getByRole("button", { name: "查看详情", exact: true }).click();
    await page.getByRole("button", { name: "关闭记忆详情", exact: true }).waitFor();
    await detail.getByRole("heading", { name: title, exact: true }).waitFor();
  };
  const close = async () => {
    await page.getByRole("button", { name: "关闭记忆详情", exact: true }).click();
    await detail.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "关闭记忆预览", exact: true }).click();
  };
  for (const query of ["identity", "身份信息"]) {
    await search.fill(query); await waitFor(async () => await page.locator("[data-memory-search-result]").count() === 3, `three identities for ${query}`);
    await screenshot(page, `search-${query}`); await open("合成长期身份记录");
    assert.equal(await detail.getByText("身份信息", { exact: true }).count(), 1);
    assert.equal(await detail.getByText("长期记忆", { exact: true }).count(), 1);
    await screenshot(page, `detail-${query}`); await page.getByRole("button", { name: "纠正记忆", exact: true }).click();
    assert.equal(await page.getByRole("textbox", { name: "记忆标签", exact: true }).inputValue(), "identity", "identity remains editable raw custom tag");
    await screenshot(page, `editing-${query}`); await page.getByRole("button", { name: "取消", exact: true }).click(); await close();
  }
  await open("合成短期身份记录"); assert.equal(await detail.getByText("短期记忆", { exact: true }).count(), 1);
  assert.equal(await detail.getByText("身份信息", { exact: true }).count(), 1); await screenshot(page, "short-term-identity"); await close();
  await open("合成旧修订偏好身份记录"); await page.getByRole("button", { name: "纠正记忆", exact: true }).click();
  assert.equal(await page.getByRole("textbox", { name: "记忆标签", exact: true }).inputValue(), "identity", "preference classification stays noneditable; identity retains raw eligibility");
  await screenshot(page, "superseded-preference-edit"); await page.getByRole("button", { name: "取消", exact: true }).click(); await close();
  await search.fill("unknown_tag"); await waitFor(async () => await page.locator("[data-memory-search-result]").count() === 1, "unknown raw tag search");
  assert.match(await page.locator("[data-memory-search-result]").innerText(), /unknown_tag/); await open("合成未知标签记录");
  assert.equal(await detail.getByText("unknown_tag", { exact: true }).count(), 1);
  await page.getByRole("button", { name: "纠正记忆", exact: true }).click();
  assert.equal(await page.getByRole("textbox", { name: "记忆标签", exact: true }).inputValue(), "unknown_tag");
  await screenshot(page, "unknown-edit"); await page.getByRole("button", { name: "取消", exact: true }).click(); await close();
  await page.reload({ waitUntil: "domcontentloaded" }); await openSearch(page); await search.fill("identity");
  await waitFor(async () => await page.locator("[data-memory-search-result]").count() === 3, "raw tag search survives refresh");
  await screenshot(page, "reloaded");
}

let cleanup = {};
try {
  await mkdir(OUT, { recursive: true }); reset("芙莉莲"); backend = await startBackend(); buildFrontendForPreview(backend.origin);
  const port = await pickOpenPort(); preview = { ...startPreview(port), origin: `http://127.0.0.1:${port}` };
  await waitForPreviewBuild(preview.origin, preview); browser = await chromium.launch({ headless: true });
  for (const width of [320, 768, 1101]) for (const name of ["short", "long"]) await runCase(`chat-${width}-${name}`, width, page => chatScenario(page, width));
  for (const width of [390, 1280]) await runCase(`memory-${width}`, width, memoryScenario);
  assert.deepEqual(errors, []); assert.deepEqual(blockedExternal, []); assert.deepEqual(caseErrors, [], "normal production scenarios");
} catch (error) { failure = error; process.exitCode = 1; }
finally {
  await browser?.close(); if (preview) await stopVite(preview);
  if (backend) { backend.server.closeAllConnections(); await new Promise(resolve => backend.server.close(resolve)); }
  cleanup = { browser_closed: !browser?.isConnected(), preview_closed: !preview || preview.child.exitCode !== null || preview.child.signalCode !== null,
    preview_exit_code: preview?.child.exitCode, preview_signal: preview?.child.signalCode, backend_closed: !backend?.server.listening };
  const source_sha256 = {};
  for (const path of sourcePaths) source_sha256[path] = createHash("sha256").update(await readFile(`${ROOT}/${path}`)).digest("hex");
  await writeFile(`${OUT}/results.json`, JSON.stringify({ status: failure ? "failed" : "passed",
    evidence: "Production build → normal /chat and /memory → isolated HTTP → real stores/layout. Busy label/name/title/body/IDs are synthetic; memory types/tags replay read-only metadata and one superseded revision. No historical original screenshot/prompt, real account/model/database, or deployed acceptance.",
    synthetic_busy_label: BUSY, records, source_sha256, scenarios, screenshots, geometry, errors, blockedExternal, caseErrors, cleanup, failure: failure?.stack }, null, 2) + "\n");
}
if (failure) throw failure;
console.log(`Role labels: ${scenarios.length} scenarios; ${screenshots.length} screenshots; ${OUT}/results.json`);
