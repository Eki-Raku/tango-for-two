import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

// Run npm run build first. Real application routes; no live account, backend, or model.
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const RUN = process.env.T2_ROLE_PREFERENCES_RUN || "";
const PROFILE_ONLY = process.env.T2_ROLE_PREFERENCES_PROFILE_ONLY === "1";
assert.match(RUN, /^[a-z0-9-]*$/, "evidence run name must be a simple directory name");
const OUT = fileURLToPath(new URL(`../output/playwright/role-preferences/${RUN ? `${RUN}/` : ""}`, import.meta.url));
const FIELDS = ["background", "speech_pattern", "world_setting", "extra_rules"];
const BASE = { valence: 0, arousal: 0, control: 0, trust: 0, distance: 0, boundary: 0 };
const MANUAL = { background: "在本地测试书店工作的合成角色。", speech_pattern: "表达简短清楚，先听完再回答。",
  world_setting: "故事发生在虚构城市的书店。", extra_rules: "不知道的事情直接说明。" };
const state = { roles: new Map(), activeRoleId: 101, failSave: false, taskId: 0, requests: [], writes: [], unexpected: [] };
const steps = [], screenshots = [], pageErrors = [], blockedExternal = [];
let backend, frontend, browser, failure;
/** @type {import("playwright").Page | undefined} */
let activePage;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function role(id, name = "偏好回归角色") {
  return { role_id: id, profile_revision: 1, role_name: name, role_name_en: "", companion_name: "你", role_timezone: null,
    source_work: "合成测试作品", portrait_url: "", avatar_url: "", role_background: "背景",
    role_appearance: "", speech_pattern: "口吻", world_setting: "世界", extra_rules: "规则",
    visual_reference_urls: [], visual_reference_evidence: [], base_point: BASE, event_deltas: [] };
}
function reset() { state.roles = new Map([[101, role(101)]]); state.activeRoleId = 101; state.failSave = false; }
async function waitFor(check, label, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await check()) return; await pause(50); }
  throw new Error(`Timed out: ${label}`);
}
async function step(name, work) {
  const start = Date.now();
  try { await work(); steps.push({ name, status: "passed", duration_ms: Date.now() - start }); }
  catch (error) { steps.push({ name, status: "failed", duration_ms: Date.now() - start, error: error.message }); throw error; }
}
function respond(res, data, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, X-T2-Device-Id",
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS" });
  res.end(JSON.stringify({ code: status, msg: status === 200 ? "ok" : "合成接口暂时无法保存，请重试", data }));
}
async function readBody(req) {
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const value = Buffer.concat(chunks).toString("utf8"); return value ? JSON.parse(value) : {};
}
function task(terminal) {
  // Deliberately failed empty field outcomes, never preset successful generated text.
  return { task_id: `synthetic-profile-${state.taskId}`, kind: "profile", state: terminal ? "succeeded" : "pending",
    phase: terminal ? null : "fan_out", started_at_ms: Date.now(), finished_at_ms: terminal ? Date.now() : null,
    elapsed_ms: 1, shards: FIELDS.map(key => ({ key, state: terminal ? "failed" : "pending" })),
    progress: { completed: terminal ? 4 : 0, total: 4 }, error: null, warnings: [], result: terminal ? { status: "ok", data: {
      candidates_by_field: Object.fromEntries(FIELDS.map(key => [key, []])),
      summaries_by_field: Object.fromEntries(FIELDS.map(key => [key, []])),
      field_outcomes: Object.fromEntries(FIELDS.map(key => [key, { state: "failed", reason_code: "WS-2003",
        reason_message: "合成任务没有生成文本，请手动填写", retryable: true }])),
      role_name_en: "", base_values: BASE, event_deltas: [], sticker_references: [],
    } } : null };
}
async function startBackend() {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost"), path = url.pathname, method = req.method;
    if (method === "OPTIONS") return respond(res, null, 204);
    state.requests.push({ path, method });
    if (path === "/api/auth/profile") return respond(res, { user_id: "role-preferences-synthetic-owner", user_name: "偏好回归用户",
      role: "super_admin", permissions: ["app.chat"], is_owner: true, account_status: "active", is_active: true,
      avatar_url: "", user_timezone: "Asia/Shanghai", display_timezone: "Asia/Shanghai" });
    if (path === "/api/access/me") return respond(res, { permissions: ["roles.view", "roles.edit.view", "roles.manage", "roles.stickers.view", "chat.view", "events.view", "workshop.view", "workshop.generate", "workshop.manage"], menus: [] });
    if (path === "/api/system/config") {
      if (method === "PUT") { const body = await readBody(req); state.writes.push({ path, body }); state.activeRoleId = body.role_id; return respond(res, null); }
      return respond(res, { role_id: state.activeRoleId, role_name: state.roles.get(state.activeRoleId)?.role_name,
        companion_name: "你", theme: "light", theme_accent: "graphite", avatar_url: "", chat_background_url: "" });
    }
    if (path === "/api/role/list") return respond(res, [...state.roles.values()]);
    if (path === "/api/role/detail") { const body = await readBody(req); return respond(res, state.roles.get(body.role_id)); }
    if (path === "/api/role/101/card" && method === "GET") {
      const saved = state.roles.get(101);
      return respond(res, { format: "tango-for-two.role-card", version: 1,
        card_id: "ee6a9465-7c4d-44e0-b540-a06e8b416051", name: saved.role_name, source_work: saved.source_work,
        interaction_mode: "remote", profile: { background: saved.role_background }, initial_memories: [] });
    }
    if (path === "/api/role/save") {
      const body = await readBody(req);
      const current = state.roles.get(body.role_id);
      const conflict = body.profile_revision !== current.profile_revision;
      state.writes.push({ path, body, accepted: !state.failSave && !conflict });
      if (state.failSave) return respond(res, null, 503);
      if (conflict) return respond(res, { error_code: "ROLE_PROFILE_CHANGED", error_message: "角色资料已更新，请重新读取" }, 409);
      const saved = { ...current, ...body, role_name: body.role_name.trim(), profile_revision: current.profile_revision + 1 };
      state.roles.set(body.role_id, saved);
      return respond(res, saved);
    }
    if (path === "/api/character/workshop/profile-candidates/start") {
      const body = await readBody(req); state.writes.push({ path, body }); state.taskId++;
      return respond(res, { status: "ok", data: task(false) });
    }
    if (path.startsWith("/api/character/workshop/tasks/")) return respond(res, { status: "ok", data: task(true) });
    if (path === "/api/character/workshop/create") {
      const body = await readBody(req), id = 200 + state.taskId; state.writes.push({ path, body });
      state.roles.set(id, { ...role(id, body.name), source_work: body.source_work, role_timezone: body.role_timezone_name ?? body.role_timezone ?? null,
        role_background: body.profile.background, speech_pattern: body.profile.speech_pattern,
        world_setting: body.profile.world_setting, extra_rules: body.profile.extra_rules });
      return respond(res, { status: "ok", data: { character_id: id, name: body.name, avatar_task: null } });
    }
    if (path === "/api/events/stream") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Access-Control-Allow-Origin": "*" });
      res.write(": synthetic role preferences fixture\n\n"); return;
    }
    if (path === "/api/features/availability") return respond(res, { schema_version: 1, features: {
      voice: false, public_role_gallery: false, sticker_auto_acquisition: false, platform_model_details: false, browser_web_push: false } });
    if (req.method === "GET" && path === "/api/public/workshop-tips") return respond(res, { items: [] });
    if (["/api/chat/unread-summary", "/api/role/avatar/generate/status"].includes(path) || /\/api\/role\/\d+\/stickers$/.test(path)) return respond(res, []);
    if (/\/api\/character\/\d+\/bond$/.test(path)) return respond(res, null);
    if (path === "/api/relationship/policy") return respond(res, { relationship_policy: null, relationship_summary: null,
      relationship_health: null, allow_intimate_relationship: false, intimacy_setting_locked: false });
    if (path === "/api/chat/chapters") {
      const item = { id: state.activeRoleId, role_id: state.activeRoleId, title: "合成空章节", status: "active", is_active: true, is_read_only: false, message_count: 0 };
      return respond(res, { active: item, chapters: [item] });
    }
    if (path === "/api/chat/history") return respond(res, []);
    if (path === "/api/chat/active-reply") return respond(res, { phase: "idle", role_id: state.activeRoleId, chapter_id: state.activeRoleId, job_id: null });
    if (path === "/api/voice/settings") return respond(res, { configured: false, languages: [] });
    if (/\/api\/role\/\d+\/voice$/.test(path)) return respond(res, null);
    if (["/api/notifications/privacy", "/api/proactive/preferences"].includes(path)) return respond(res, { push_preview_level: "off" });
    if (["/api/proactive/status", "/api/schedule/today"].includes(path)) return respond(res, null);
    state.unexpected.push({ path, method }); return respond(res, null, 404);
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { server, origin: `http://127.0.0.1:${address.port}` };
}
async function startFrontend() {
  const build = resolve(process.env.T2_ROLE_PREFERENCES_BUILD_DIR || resolve(ROOT, "build-game-app/client")); await stat(`${build}/index.html`);
  const mime = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    if (path === "/t2-config.json") { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ backendPath: backend.origin })); }
    let file = resolve(build, `.${path}`);
    if (!file.startsWith(`${build}/`)) file = `${build}/index.html`;
    try { if (!(await stat(file)).isFile()) file = `${build}/index.html`; } catch { file = `${build}/index.html`; }
    res.writeHead(200, { "Content-Type": mime[extname(file)] || "application/octet-stream", "Cache-Control": "no-store" }); res.end(await readFile(file));
  });
  server.listen(Number(process.env.T2_ROLE_PREFERENCES_PORT || 0), "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { server, origin: `http://127.0.0.1:${address.port}` };
}
async function open(viewport) {
  const context = await browser.newContext({ viewport, timezoneId: "America/Los_Angeles", reducedMotion: "reduce" });
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if ([frontend.origin, backend.origin].includes(url.origin) || ["data:", "blob:"].includes(url.protocol)) return route.continue();
    blockedExternal.push(`${url.origin}${url.pathname}`); return route.abort("blockedbyclient");
  });
  await context.addInitScript(({ backendScope }) => {
    localStorage.setItem("t2_auth_session_v2", JSON.stringify({ version: 2, backendScope, tokenVersion: 1,
      accessToken: "synthetic-role-preferences-access", sessionId: "synthetic-role-preferences-session" }));
  }, { backendScope: backend.origin });
  const page = await context.newPage(); activePage = page; page.setDefaultTimeout(15000);
  page.on("pageerror", error => pageErrors.push(error.message)); return { page, context };
}
async function capture(page, name, target) {
  if (target) await target.evaluate(element => element.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: `${OUT}${name}.png`, animations: "disabled" }); screenshots.push(`${OUT}${name}.png`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, "no horizontal page overflow");
}
const follow = page => page.getByRole("checkbox", { name: "跟随用户时区", exact: true });
const timezone = page => page.getByRole("combobox", { name: "角色时区覆盖", exact: true });
async function timezoneIs(page, expected) { await waitFor(async () => (await timezone(page).inputValue()).includes(expected), `timezone ${expected}`); }
async function edit(page, id = 101) {
  await page.goto(`${frontend.origin}/roles/${id}/edit`, { waitUntil: "domcontentloaded" }); await follow(page).waitFor();
  assert.equal(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone), "America/Los_Angeles");
}
async function save(page, expected, id = 101) {
  const count = state.writes.length; await page.getByRole("button", { name: "保存基本信息", exact: true }).click();
  await waitFor(() => state.writes.length > count && state.roles.get(id).role_timezone === expected, "persist explicit timezone save");
  assert.equal(state.writes.at(-1).body.role_timezone, expected); await page.getByText("角色已保存", { exact: true }).waitFor();
}
async function reload(page) { await page.reload({ waitUntil: "domcontentloaded" }); await follow(page).waitFor(); }
async function existingRole(page, label) {
  await edit(page);
  await step(`${label} UX-018: account timezone default and query cancellation preserve selection`, async () => {
    assert.equal(await follow(page).isChecked(), true); await follow(page).uncheck(); await timezoneIs(page, "上海");
    await timezone(page).fill("Tokyo"); await page.getByRole("option", { name: /Asia\/Tokyo/ }).waitFor();
    await timezone(page).press("Escape"); await timezoneIs(page, "上海");
    await timezone(page).fill("Tokyo"); await page.getByLabel("角色名称", { exact: true }).click(); await timezoneIs(page, "上海");
    await timezone(page).fill("Tokyo"); await page.getByRole("option", { name: /Asia\/Tokyo/ }).click(); await timezoneIs(page, "东京");
    await follow(page).check(); await follow(page).uncheck(); await timezoneIs(page, "东京");
    await capture(page, `${label}-tokyo-selected`, timezone(page));
  });
  await step(`${label} UX-018: failed save retains draft, retry and reload persist Tokyo`, async () => {
    state.failSave = true; const count = state.writes.length;
    await page.getByRole("button", { name: "保存基本信息", exact: true }).click();
    await waitFor(() => state.writes.length > count, "failed save request recorded");
    await page.getByText(/合成接口暂时无法保存/).waitFor(); assert.equal(state.roles.get(101).role_timezone, null);
    assert.equal(state.writes.at(-1).accepted, false); await timezoneIs(page, "东京"); assert.equal(await follow(page).isChecked(), false);
    state.failSave = false; await save(page, "Asia/Tokyo"); await reload(page);
    assert.equal(await follow(page).isChecked(), false); await timezoneIs(page, "东京");
    await capture(page, `${label}-tokyo-reloaded`, timezone(page));
  });
  await step(`${label} UX-018: restoring follow survives save and reload, next override defaults Shanghai`, async () => {
    await follow(page).check(); await save(page, null); await reload(page); assert.equal(await follow(page).isChecked(), true);
    assert.equal(await timezone(page).count(), 0); await follow(page).uncheck(); await timezoneIs(page, "上海");
    await follow(page).check(); await capture(page, `${label}-follow-reloaded`, follow(page));
  });
  await step(`${label} 导出时检查角色名称、称呼和时区是否仍有未保存的改动`, async () => {
    const button = page.getByRole("button", { name: "导出角色卡", exact: true });
    const roleName = page.getByLabel("角色名称", { exact: true });
    const nickname = page.getByLabel("角色对你的称呼", { exact: true });
    const originalName = await roleName.inputValue();
    const originalNickname = await nickname.inputValue();
    const writesBefore = state.writes.length;
    const requestsBefore = state.requests.length;
    // 依次组合三个字段，再反向走回起点。恢复一个字段时，其他未保存的改动仍要挡住导出。
    for (const changes of [0, 1, 3, 2, 6, 7, 5, 4, 0].concat([4, 5, 7, 6, 2, 3, 1, 0])) {
      await roleName.fill(changes & 1 ? originalName + "草稿" : originalName);
      await nickname.fill(changes & 2 ? originalNickname + "草稿称呼" : originalNickname);
      await follow(page).setChecked(!(changes & 4));
      assert.equal(await button.isEnabled(), changes === 0, `待保存字段组合 ${changes}`);
      if (changes) {
        await button.focus();
        await page.keyboard.press("Enter");
      }
    }
    assert.equal(state.writes.length, writesBefore);
    assert.equal(state.requests.slice(requestsBefore).filter(item => item.path.endsWith("/card")).length, 0);
  });
  await step(`${label} 切回跟随时区并重载后可导出角色卡`, async () => {
    const button = page.getByRole("button", { name: "导出角色卡", exact: true });
    const requestStart = state.requests.length;
    const writeStart = state.writes.length;
    assert.equal(state.roles.get(101).role_timezone, null);
    const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
    assert.equal(download.suggestedFilename(), "偏好回归角色.t2-card.json");
    const card = JSON.parse(await readFile(await download.path(), "utf8"));
    assert.equal(card.format, "tango-for-two.role-card");
    assert.equal(card.name, state.roles.get(101).role_name);
    assert.equal(card.profile.background, state.roles.get(101).role_background);
    assert.equal(state.writes.length, writeStart);
    assert.deepEqual(state.requests.slice(requestStart).filter(item => item.path.endsWith("/card")),
      [{ path: "/api/role/101/card", method: "GET" }]);
  });
  await step(`${label}: stale profile retains the draft until an explicit reload, then uses normalized saved data`, async () => {
    const input = page.getByLabel("角色名称", { exact: true });
    const saveButton = page.getByRole("button", { name: "保存基本信息", exact: true });
    const previous = state.roles.get(101);
    state.roles.set(101, { ...previous, role_name: "另一处已更新角色", profile_revision: previous.profile_revision + 1 });
    await input.fill("当前页尚未保存"); await saveButton.click();
    await page.getByText("角色资料已有更新。重新读取会放弃此页未保存的修改。", { exact: true }).waitFor();
    assert.equal(await input.inputValue(), "当前页尚未保存");
    assert.equal(state.roles.get(101).role_name, "另一处已更新角色");
    assert.equal(state.writes.at(-1).body.profile_revision, previous.profile_revision);
    await capture(page, `${label}-profile-conflict`);
    await page.getByRole("button", { name: "重新读取角色资料" }).click();
    await waitFor(async () => (await input.inputValue()) === "另一处已更新角色", "reload the authoritative profile");
    await input.fill("  更新后重新保存  "); await saveButton.click();
    await page.getByText("角色已保存", { exact: true }).waitFor();
    assert.equal(await input.inputValue(), "更新后重新保存");
    assert.equal(state.roles.get(101).profile_revision, previous.profile_revision + 2);
  });
}
async function workshop(page, label) {
  await page.goto(`${frontend.origin}/workshop`, { waitUntil: "domcontentloaded" });
  await step(`${label} 交流方式可通过键盘选择，说明在视口内`, async () => {
    const mode = page.getByRole("radiogroup", { name: "交流方式", exact: true });
    const remote = mode.getByRole("radio", { name: "远程聊天", exact: true });
    const scene = mode.getByRole("radio", { name: "场景互动", exact: true });
    await remote.click();
    assert.equal(await remote.getAttribute("aria-checked"), "true");
    await remote.press("ArrowRight");
    assert.equal(await scene.getAttribute("aria-checked"), "true");
    assert.equal(await scene.evaluate(element => element === document.activeElement), true);
    const button = page.getByRole("button", { name: "交流方式说明", exact: true });
    await button.focus();
    const help = page.getByRole("tooltip");
    await help.getByText("远程聊天像互发消息；场景互动可穿插可观察的动作与场景描述。", { exact: true }).waitFor();
    const bounds = await help.boundingBox();
    const viewport = page.viewportSize();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= viewport.width + 1);
    await capture(page, `${label}-interaction-mode`);
    await button.press("Escape");
    await help.waitFor({ state: "hidden" });
  });
  await step(`${label} UX-018: manual creation from synthetic failed placeholders keeps null timezone`, async () => {
    await page.getByPlaceholder("输入角色名字", { exact: true }).fill(`手填角色-${label}`);
    await page.getByPlaceholder("输入作品名称", { exact: true }).fill("合成测试作品");
    await page.getByRole("button", { name: "生成角色设定", exact: true }).click();
    const nextPages = { speech_pattern: "说话方式", world_setting: "世界设定", extra_rules: "额外规则" };
    const pager = page.getByRole("navigation", { name: "设定翻页" });
    for (const key of FIELDS) {
      if (nextPages[key]) await pager.getByRole("button", { name: nextPages[key], exact: true }).click();
      const input = page.locator(`#workshop-${key}`);
      await input.waitFor();
      assert.equal(await input.inputValue(), "");
      await input.fill(MANUAL[key]);
    }
    await page.getByRole("button", { name: "不添加初始记忆", exact: true }).click();
    await page.getByRole("radiogroup", { name: "生成角色画像", exact: true }).getByText("暂不生成", { exact: true }).click();
    await page.getByRole("button", { name: "创建角色", exact: true }).click(); await page.waitForURL("**/chat");
    const written = state.writes.slice().reverse().find(item => item.path.endsWith("/workshop/create"));
    assert.ok(written); assert.deepEqual(written.body.profile, MANUAL); assert.equal(written.body.generate_avatar, false);
    assert.equal(Object.hasOwn(written.body, "role_timezone"), false, "creation must not send an implicit timezone override");
    assert.equal(Object.hasOwn(written.body, "role_timezone_name"), false, "creation must not send a database timezone override");
    const id = state.activeRoleId;
    assert.equal(state.roles.get(id).role_timezone, null); await edit(page, id); assert.equal(await follow(page).isChecked(), true);
    await reload(page); assert.equal(await follow(page).isChecked(), true); await follow(page).uncheck(); await timezoneIs(page, "上海");
    await save(page, "Asia/Shanghai", id); await reload(page); await timezoneIs(page, "上海");
    assert.equal(await follow(page).isChecked(), false); await capture(page, `${label}-created-shanghai-reloaded`, timezone(page));
  });
}
async function closeRuntime() {
  await browser?.close();
  for (const item of [frontend, backend]) if (item) { item.server.closeAllConnections(); await new Promise(resolve => item.server.close(resolve)); }
}
try {
  await mkdir(OUT, { recursive: true }); backend = await startBackend(); frontend = await startFrontend(); browser = await chromium.launch({ headless: true });
  for (const [label, viewport] of [["desktop", { width: 1440, height: 1000 }], ["mobile", { width: 390, height: 844 }]]) {
    reset();
    const { page, context } = await open(viewport);
    await existingRole(page, label);
    if (!PROFILE_ONLY) await workshop(page, label);
    await context.close();
  }
  await step("isolation: all requests explicit, no live model or external service invoked", async () => {
    assert.deepEqual(pageErrors, []); assert.deepEqual(blockedExternal, []); assert.deepEqual(state.unexpected, []);
    const starts = state.requests.filter(item => /\/start$|\/generate$|\/chat\/send$/.test(item.path));
    assert.equal(starts.length, PROFILE_ONLY ? 0 : 2); assert.ok(starts.every(item => item.path === "/api/character/workshop/profile-candidates/start"));
    assert.equal(state.writes.filter(item => item.path.endsWith("/workshop/create")).length, PROFILE_ONLY ? 0 : 2);
  });
} catch (error) {
  failure = error; process.exitCode = 1;
  if (activePage && !activePage.isClosed()) await activePage.screenshot({ path: `${OUT}failure.png` }).catch(() => {});
} finally {
  await closeRuntime();
  await writeFile(`${OUT}results.json`, `${JSON.stringify({ status: failure ? "failed" : "passed",
    evidence: "Real browser on production /roles/:id/edit and /workshop; synthetic HTTP persistence only. Workshop task returns failed empty field placeholders; profile text is entered manually. No real model quality or deployed-business acceptance claimed.",
    browserTimezone: "America/Los_Angeles", accountTimezone: "Asia/Shanghai", profileOnly: PROFILE_ONLY,
    viewportEvidence: "Effective CSS viewport and deviceScaleFactor; not a claim of the original cloud browser zoom or unknown scroll offset.",
    steps, screenshots, pageErrors, blockedExternal,
    requests: state.requests, writes: state.writes, unexpected: state.unexpected, savedRoles: [...state.roles.values()], failure: failure?.stack,
    cleanup: { browser_closed: true, frontend_closed: !frontend?.server.listening, backend_closed: !backend?.server.listening } }, null, 2)}\n`);
}
if (failure) throw failure;
console.log(`Role preferences browser regression passed: ${steps.length} steps; ${OUT}results.json`);
