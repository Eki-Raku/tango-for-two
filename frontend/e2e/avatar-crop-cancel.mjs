import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { chromium } from "playwright";
import { assertDialogTabEdges } from "./dialog-tab-cycle.mjs";
import { resizeFourCorners } from "./role-crop-handles.mjs";

// Production routes with isolated HTTP persistence. No live account, asset, or model.
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUT = fileURLToPath(new URL("../output/playwright/avatar-crop-cancel/browser/", import.meta.url));
const ORIGINAL = "00000000-0000-4000-8000-000000000001";
const steps = [], screenshots = [], pageErrors = [], blockedExternal = [], runs = [], textLayouts = [], caseErrors = [];
let state, backend, frontend, browser, activePage, caseName, failure;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(check, label, timeout = 20000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) { if (await check()) return; await pause(50); }
  throw new Error(`Timed out: ${label}`);
}
async function step(name, work) {
  const started = Date.now();
  try { await work(); steps.push({ name: `${caseName}: ${name}`, status: "passed", duration_ms: Date.now() - started }); }
  catch (error) { steps.push({ name: `${caseName}: ${name}`, status: "failed", error: error.message }); throw error; }
}
function syntheticPng(width = 512, height = 768) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const face = ((x - 256) / 95) ** 2 + ((y - 205) / 125) ** 2 < 1;
    const color = face ? [227, 192, 139] : y > 350 && x > 100 && x < 412 ? [57, 111, 115] : [238, 234, 220];
    const offset = y * (width * 3 + 1) + 1 + x * 3;
    for (let c = 0; c < 3; c++) raw[offset + c] = color[c];
  }
  function chunk(type, bytes) {
    const data = Buffer.concat([Buffer.from(type), bytes]); let crc = 0xffffffff;
    for (const byte of data) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
    const length = Buffer.alloc(4), checksum = Buffer.alloc(4); length.writeUInt32BE(bytes.length); checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([length, data, checksum]);
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const PNG = syntheticPng();
function media(source = null, revision = 1) {
  const key = source || "old";
  return { role_id: 101, media_revision: revision, original_asset_id: source, original_url: source ? `/api/assets/${source}` : null,
    portrait_url: `/public-assets/${key}-portrait.png`, avatar_url: `/public-assets/${key}-avatar.png` };
}
function reset() {
  state = { role: { role_id: 101, role_name: "合成头像恢复角色", role_timezone: null, companion_name: "你", source_work: "离线验证作品",
    role_background: "合成背景", speech_pattern: "简短清楚", world_setting: "虚构地点", extra_rules: "不知道就说明", role_appearance: "",
    base_point: { valence: 0, arousal: 0, control: 0, trust: 0, distance: 0, boundary: 0 }, event_deltas: [],
    visual_reference_urls: [], visual_reference_evidence: [], ...media(ORIGINAL, 4) },
    requests: [], writes: [], unexpected: [], pixelHashes: {}, originalPng: PNG };
}
function respond(res, data, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, X-T2-Device-Id", "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS" });
  res.end(JSON.stringify({ code: status, msg: status === 200 ? "ok" : "合成接口暂时不可用，请重试", data }));
}
async function bytes(req) { const chunks = []; for await (const chunk of req) chunks.push(chunk); return Buffer.concat(chunks); }
async function body(req) { const text = (await bytes(req)).toString("utf8"); return text ? JSON.parse(text) : {}; }
async function startBackend() {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost"), path = url.pathname, method = req.method;
    if (method === "OPTIONS") return respond(res, null, 204);
    state.requests.push({ path, query: url.search, method });
    if (path.startsWith("/public-assets/") || path.startsWith("/api/assets/")) {
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }); return res.end(path.startsWith("/api/assets/") ? state.originalPng : PNG);
    }
    if (path === "/api/auth/profile") return respond(res, { user_id: "avatar-recovery-synthetic-owner", user_name: "合成头像回归用户",
      role: "super_admin", permissions: ["app.chat"], is_owner: true, account_status: "active", is_active: true,
      avatar_url: "", user_timezone: "Asia/Shanghai", display_timezone: "Asia/Shanghai" });
    if (path === "/api/access/me") return respond(res, { permissions: [
      "roles.view", "roles.edit.view", "roles.manage", "chat.view", "events.view",
    ], menus: [] });
    if (path === "/api/system/config" && method === "POST") return respond(res, { role_id: 101, role_name: state.role.role_name, companion_name: "你", theme: "light", theme_accent: "graphite", avatar_url: "", chat_background_url: "" });
    if (path === "/api/auth/context") return respond(res, { authenticated: true, anonymous: false, mode: "remote", user: null });
    if (path === "/api/auth/sessions") return respond(res, []);
    if (path === "/api/role/list") return respond(res, [state.role]);
    if (path === "/api/role/detail") { await body(req); return respond(res, state.role); }
    if (path === "/api/role/avatar/generate/status") return respond(res, []);
    if (path === "/api/role/avatar" && method === "POST") {
      await bytes(req); state.writes.push({ path, method }); return respond(res, null, 503);
    }
    if (path === "/api/events/stream") { res.writeHead(200, { "Content-Type": "text/event-stream", "Access-Control-Allow-Origin": "*" }); res.write(": synthetic fixture\n\n"); return; }
    if (path === "/api/features/availability") return respond(res, { schema_version: 1, features: { voice: false, public_role_gallery: false, sticker_auto_acquisition: false, platform_model_details: false, browser_web_push: false } });
    if (["/api/chat/unread-summary", "/api/role/101/stickers"].includes(path)) return respond(res, []);
    if (path === "/api/character/101/bond") return respond(res, null);
    if (["/api/proactive/preferences", "/api/notifications/privacy"].includes(path)) return respond(res, { push_preview_level: "off" });
    if (path === "/api/relationship/policy") return respond(res, { relationship_policy: null, relationship_summary: null, relationship_health: null, allow_intimate_relationship: false, intimacy_setting_locked: false });
    state.unexpected.push({ path, method }); return respond(res, null, 404);
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { server, origin: `http://127.0.0.1:${address.port}` };
}
async function startFrontend() {
  const build = resolve(ROOT, "build-game-app/client"); await stat(`${build}/index.html`);
  const mime = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    if (path === "/t2-config.json") { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ backendPath: backend.origin })); }
    let file = resolve(build, `.${path}`); if (!file.startsWith(`${build}/`)) file = `${build}/index.html`;
    try { if (!(await stat(file)).isFile()) file = `${build}/index.html`; } catch { file = `${build}/index.html`; }
    res.writeHead(200, { "Content-Type": mime[extname(file)] || "application/octet-stream", "Cache-Control": "no-store" }); res.end(await readFile(file));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { server, origin: `http://127.0.0.1:${address.port}` };
}
const region = page => page.getByRole("region", { name: "角色图片", exact: true });
async function capture(page, suffix, locator) {
  if (locator) await locator.evaluate(element => element.scrollIntoView({ block: "center" }));
  const path = `${OUT}${caseName}-${suffix}.png`; await page.screenshot({ path, animations: "disabled" }); screenshots.push(path);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, "page fits viewport horizontally");
}
async function assertReadableText(locator) {
  const layout = await locator.evaluate(element => {
    const box = element.getBoundingClientRect(), nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), rects = [];
    while (nodes.nextNode()) {
      if (!nodes.currentNode.textContent.trim()) continue;
      const range = document.createRange(); range.selectNodeContents(nodes.currentNode);
      for (const rect of range.getClientRects()) rects.push({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
    }
    return { text: element.textContent, left: box.left, right: box.right, viewport: innerWidth, rects };
  });
  textLayouts.push({ case: caseName, ...layout });
  assert.ok(layout.rects.length > 0);
  for (const rect of layout.rects) assert.ok(rect.left >= Math.max(0, layout.left) - 1 && rect.right <= Math.min(layout.viewport, layout.right) + 1,
    `visible text fits its actual element and viewport: ${JSON.stringify(layout)}`);
}
async function openMedia(page) {
  await page.getByRole("tab", { name: "图片与表情", exact: true }).click();
  await region(page).waitFor();
}
async function edit(page) {
  await page.goto(`${frontend.origin}/roles/101/edit`, { waitUntil: "domcontentloaded" });
  await openMedia(page);
}
async function closeRuntime() {
  await browser?.close();
  for (const item of [frontend, backend]) if (item) { item.server.closeAllConnections(); await new Promise(resolve => item.server.close(resolve)); }
}
async function runCase(name, viewport, work, touch = false) {
  caseName = name; reset(); backend = null; frontend = null; browser = null;
  try {
    backend = await startBackend(); frontend = await startFrontend(); browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport, reducedMotion: "reduce", hasTouch: touch, isMobile: touch });
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if ([frontend.origin, backend.origin].includes(url.origin) || ["data:", "blob:", "about:"].includes(url.protocol)) return route.continue();
      blockedExternal.push(`${url.origin}${url.pathname}`); return route.abort("blockedbyclient");
    });
    await context.addInitScript(({ backendScope }) => localStorage.setItem("t2_auth_session_v2", JSON.stringify({ version: 2, backendScope, tokenVersion: 1,
      accessToken: "synthetic-avatar-access", sessionId: "synthetic-avatar-session" })), { backendScope: backend.origin });
    const page = await context.newPage(); activePage = page; page.setDefaultTimeout(15000); page.on("pageerror", error => pageErrors.push({ case: name, message: error.message }));
    await work(page); assert.deepEqual(state.unexpected, [], "every request has an explicit isolated fixture");
    assert.deepEqual(state.requests.filter(item => item.method !== "GET" && !(item.method === "POST" && ["/api/role/detail", "/api/system/config"].includes(item.path))), [], "no mutation request after cancellation");
    assert.equal(state.requests.some(item => /\/generate\/start$|\/generate$/.test(item.path)), false, "recovery never starts a new image generation");
  } catch (error) {
    if (activePage && !activePage.isClosed()) await activePage.screenshot({ path: `${OUT}${caseName}-failure.png` }).catch(() => {}); throw error;
  } finally {
    await closeRuntime(); runs.push({ name, requests: state.requests, writes: state.writes, unexpected: state.unexpected, pixelHashes: state.pixelHashes,
      finalMedia: media(state.role.original_asset_id, state.role.media_revision), cleanup: { browser_closed: true, frontend_closed: !frontend?.server.listening, backend_closed: !backend?.server.listening } });
  }
}
async function visiblePixels(image, key) {
  await waitFor(() => image.evaluate(element => element.complete && element.naturalWidth > 0), "saved image pixels loaded");
  // Chromium varies the antialiasing of the surrounding 2px card radius between layers.
  // Compare every image pixel on an identical rectangular surface. Full page captures keep the live radius.
  const hash = createHash("sha256").update(await image.screenshot({
    animations: "disabled", style: ".role-gallery-portrait { border-radius: 0 !important; }",
  })).digest("hex");
  if (state.pixelHashes[key]) assert.equal(hash, state.pixelHashes[key], `${key} visible pixels unchanged`);
  else state.pixelHashes[key] = hash;
}
async function portrait(page, suffix) {
  await page.goto(`${frontend.origin}/roles`);
  const image = page.locator("[data-role-card-front-visual] img"); await image.waitFor();
  assert.equal(await image.getAttribute("alt"), state.role.role_name);
  assert.match(await image.getAttribute("src"), /-portrait\.png/);
  await visiblePixels(image, "portrait"); await capture(page, suffix, image);
}
async function unchangedPair(page, label) {
  assert.deepEqual(state.writes, [], "cancellation must not upload, generate or retry");
  assert.equal(state.role.media_revision, 4);
  assert.equal(state.role.original_asset_id, ORIGINAL);
  assert.equal(state.role.avatar_url, `/public-assets/${ORIGINAL}-avatar.png`);
  assert.equal(state.role.portrait_url, `/public-assets/${ORIGINAL}-portrait.png`);
  const avatar = region(page).getByRole("img", { name: `${state.role.role_name}头像`, exact: true });
  assert.match(await avatar.getAttribute("src"), /-avatar\.png/);
  await visiblePixels(avatar, "avatar");
  await capture(page, label, region(page));
}
async function enterCrop(page, phase) {
  await region(page).getByRole("button", { name: "调整裁剪", exact: true }).click();
  const first = page.getByRole("dialog", { name: "第 1 步：裁剪半身像", exact: true }); await first.waitFor();
  await waitFor(() => first.locator("img").evaluateAll(images => images.length > 0 && images.every(image => image.complete && image.naturalWidth > 0)), "offline original pixels loaded");
  if (phase === 2) {
    await page.getByRole("button", { name: "下一步：裁剪头像", exact: true }).click();
    await page.getByRole("dialog", { name: "第 2 步：裁剪头像", exact: true }).waitFor();
  }
  await waitFor(() => page.getByRole("button", { name: phase === 1 ? "下一步：裁剪头像" : "保存两张图片", exact: true }).isEnabled(), "crop is ready");
}
async function cancelCrop(page, phase, delayed) {
  await portrait(page, "portrait-before"); await edit(page); await unchangedPair(page, "before"); await enterCrop(page, phase);
  await step(`step ${phase} ${delayed ? "cancel pending canvas export" : "ordinary cancel"} preserves existing pair`, async () => {
    await capture(page, "crop-open"); await assertReadableText(page.getByRole("button", { name: "取消", exact: true }));
    if (delayed) {
      await page.evaluate(() => {
        const native = HTMLCanvasElement.prototype.toBlob;
        window.cropExports = [];
        HTMLCanvasElement.prototype.toBlob = function(callback, ...args) {
          native.call(this, blob => window.cropExports.push(() => callback(blob)), ...args);
        };
      });
      await page.getByRole("button", { name: phase === 1 ? "下一步：裁剪头像" : "保存两张图片", exact: true }).click();
      await page.waitForFunction(() => window.cropExports.length === 1);
    }
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await waitFor(async () => await page.getByRole("dialog").count() === 0, "cancel closes crop");
    if (delayed) {
      await page.evaluate(() => window.cropExports.splice(0).forEach(release => release()));
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    assert.equal(await page.getByRole("dialog").count(), 0, "late export cannot reopen crop");
    await unchangedPair(page, "cancelled");
    await enterCrop(page, 1); await page.getByRole("button", { name: "取消", exact: true }).click();
    await page.reload(); await openMedia(page); await unchangedPair(page, "reloaded"); await portrait(page, "portrait-after");
  });
}
try {
  await mkdir(OUT, { recursive: true });
  const errors = [];
  for (const [label, viewport] of [["desktop", { width: 1440, height: 1000 }], ["mobile", { width: 390, height: 844 }]]) {
    for (const phase of [1, 2]) for (const delayed of [false, true]) {
      try { await runCase(`${label}-step${phase}-${delayed ? "late" : "ordinary"}`, viewport, page => cancelCrop(page, phase, delayed)); }
      catch (error) { caseErrors.push({ case: caseName, error: error.message }); errors.push(error); }
    }
  }
  for (const [name, viewport, touch] of /** @type {[string, { width: number, height: number }, boolean][]} */ ([
    ["desktop", { width: 1180, height: 1000 }, false],
    ["touch-portrait", { width: 390, height: 844 }, true],
    ["touch-landscape", { width: 896, height: 376 }, true],
  ])) {
    try {
      await runCase(`${name}-compiled-crop-interaction`, viewport, async page => {
        await edit(page);
        await enterCrop(page, 1);
        for (const phase of [1, 2]) {
          const dialog = page.getByRole("dialog", { name: phase === 1 ? "第 1 步：裁剪半身像" : "第 2 步：裁剪头像", exact: true });
          const confirm = dialog.getByRole("button", { name: phase === 1 ? "下一步：裁剪头像" : "保存两张图片", exact: true });
          await step(`compiled route phase ${phase}: four corners, far edges, and Tab cycling`, async () => {
            await resizeFourCorners(page, touch, true);
            await assertDialogTabEdges(page, dialog,
              dialog.locator(".ReactCrop__crop-selection"),
              dialog.getByRole("button", { name: "关闭弹窗", exact: true }));
            const box = await confirm.boundingBox();
            assert.ok(box && box.y >= 0 && box.y + box.height <= viewport.height, "确认操作必须留在视口内");
          });
          if (phase === 1) {
            await confirm.click();
            await page.getByRole("dialog", { name: "第 2 步：裁剪头像", exact: true }).waitFor();
          } else await dialog.getByRole("button", { name: "取消", exact: true }).click();
        }
        await unchangedPair(page, "interaction-cancelled");
      }, touch);
    } catch (error) { caseErrors.push({ case: caseName, error: error.message }); errors.push(error); }
  }
  await runCase("source-aspect", { width: 390, height: 844 }, async page => {
    await edit(page);
    for (const [width, height] of [[1, 8192], [8192, 1], [641, 959]]) {
      state.originalPng = syntheticPng(width, height);
      await page.reload();
      await openMedia(page);
      await enterCrop(page, 1);
      await step(`initial crop uses the decoded ${width} by ${height} original in both steps`, async () => {
        for (const aspect of [12 / 17, 1]) {
          const title = aspect === 1 ? "第 2 步：裁剪头像" : "第 1 步：裁剪半身像";
          const dialog = page.getByRole("dialog", { name: title, exact: true });
          await dialog.waitFor();
          const image = dialog.locator("img");
          await waitFor(() => image.evaluateAll(nodes => nodes.length === 1 && nodes[0].complete && nodes[0].naturalWidth > 0), "source decoded");
          assert.deepEqual(await image.evaluate(node => [node.naturalWidth, node.naturalHeight]), [width, height]);
          const selected = await dialog.locator(".ReactCrop__crop-selection").evaluate(node => {
            if (!(node instanceof HTMLElement)) throw new Error("missing crop selection");
            return [node.style.width, node.style.height];
          });
          assert.ok(selected.every(value => value.endsWith("%")));
          const [w, h] = selected.map(parseFloat);
          assert.ok(w > 0 && w <= 100 && h > 0 && h <= 100);
          // Browsers serialize inline styles to fewer decimal places than JavaScript numbers.
          assert.ok(Math.abs(width * w / (height * h) - aspect) < 1e-5, JSON.stringify({ width, height, aspect, selected }));
          if (aspect !== 1) await dialog.getByRole("button", { name: "下一步：裁剪头像" }).click();
        }
        await page.getByRole("button", { name: "取消", exact: true }).click();
      });
    }
  });
  assert.deepEqual(pageErrors, []); assert.deepEqual(blockedExternal, []);
  if (errors.length) throw new AggregateError(errors, `${errors.length} crop cancellation scenarios failed`);
} catch (error) { failure = error; process.exitCode = 1; }
finally {
  await writeFile(`${OUT}results.json`, `${JSON.stringify({ status: failure ? "failed" : "passed",
    evidence: "Production role edit in Chromium, isolated synthetic HTTP and offline PNG. Native canvas encoder callbacks are held only in cancellation race scenarios. No real role, model, database or deployed acceptance.",
    steps, screenshots, textLayouts, pageErrors, blockedExternal, runs, caseErrors, failure: failure?.stack }, null, 2)}\n`);
}
if (failure) throw failure;
console.log(`Avatar crop cancellation passed: ${steps.length} steps; ${OUT}results.json`);
