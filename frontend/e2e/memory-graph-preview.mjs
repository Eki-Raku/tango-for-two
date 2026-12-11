// 实际编译页面 + 合成 HTTP/auth；不验证真实 JWT、账号或模型业务。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { resolve, extname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createGraphPreviewFixture } from "./memory-graph-preview.fixture.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = process.env.T2_GRAPH_PREVIEW_OUTPUT || resolve(root, "output/playwright/memory-graph-preview");
const run = new Date().toISOString().replaceAll(/[:.]/g, "-");
const runOutput = resolve(output, `run-${run}`);
const build = resolve(root, "build-game-app/client");
let origin;
const backend = "http://127.0.0.1:55446";
await mkdir(runOutput, { recursive: true });
const receipt = { startedAt: new Date().toISOString(), mode: "compiled /memory; synthetic HTTP/auth only", build: {},
  cases: [], geometry: [], console: [], errors: [], unexpectedWrites: [], externalRequests: [], fixtures: [], screenshots: [], cleanup: {} };
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
async function manifest(directory) {
  const entries = {};
  async function visit(folder) {
    for (const entry of (await readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = resolve(folder, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) entries[relative(directory, path)] = hash(await readFile(path));
    }
  }
  await visit(directory); return entries;
}
const files = await manifest(build);
await writeFile(resolve(runOutput, "build-client-manifest.json"), JSON.stringify(files, null, 2));
receipt.build = { path: build, fileCount: Object.keys(files).length, indexSha256: files["index.html"],
  manifestSha256: hash(await readFile(resolve(runOutput, "build-client-manifest.json"))),
  versionMetadataFiles: Object.keys(files).filter(file => /version.*\.json$/.test(file)),
  default50xPresent: Object.hasOwn(files, "50x.html") };
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, origin).pathname;
  if (pathname === "/t2-config.json") {
    response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ backendPath: backend })); return;
  }
  const file = resolve(build, `.${pathname}`);
  if (file !== build && !file.startsWith(`${build}/`)) { response.writeHead(403).end(); return; }
  const mime = { ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml",
    ".woff2": "font/woff2", ".png": "image/png", ".html": "text/html" };
  try { response.setHeader("Content-Type", mime[extname(file)] || "application/octet-stream"); response.end(await readFile(file)); }
  catch { response.setHeader("Content-Type", "text/html"); response.end(await readFile(resolve(build, "index.html"))); }
});
let browser, activePage, listening = false;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, message, timeout = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeout) { if (await check()) return; await sleep(100); }
  throw new Error(message);
}
const roundBox = box => Object.fromEntries(Object.entries(box).map(([key, value]) => [key, Math.round(value * 100) / 100]));
async function box(locator) { const value = await locator.boundingBox(); assert.ok(value, "visible geometry required"); return value; }
function sameBox(a, b, message, tolerance = 1.25) {
  for (const key of ["x", "y", "width", "height"]) assert.ok(Math.abs(a[key] - b[key]) <= tolerance, `${message}: ${key} ${a[key]} -> ${b[key]}`);
}
async function shot(page, name) {
  const path = resolve(runOutput, `${name}.png`); await page.screenshot({ path }); receipt.screenshots.push(path);
}
const view = page => page.locator("[data-memory-canvas] > g").getAttribute("transform");
async function nodes(page) {
  return page.locator("[data-memory-node]").evaluateAll(elements => elements.map(element => {
    const bounds = element.querySelector("[data-memory-node-core]").getBoundingClientRect();
    const label = element.querySelector("text").getBoundingClientRect();
    return { id: Number(element.dataset.nodeId), kind: element.dataset.nodeKind, transform: element.getAttribute("transform"),
      x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2,
      label: { x: label.x, y: label.y, width: label.width, height: label.height }, text: element.textContent };
  }));
}
async function visibleNode(page, exclude = []) {
  const stage = await box(page.locator("[data-memory-canvas]"));
  for (const node of await nodes(page)) {
    if (exclude.includes(node.id) || node.x < stage.x + 30 || node.x > stage.x + stage.width - 30 || node.y < stage.y + 90 || node.y > stage.y + stage.height - 65) continue;
    const hit = await page.evaluate(({ x, y, id }) => document.elementFromPoint(x, y)?.closest("[data-memory-node]")?.getAttribute("data-node-id") === String(id), node);
    if (hit) return node;
  }
  throw new Error("no unobstructed visible graph node");
}
async function blankPoint(page) {
  return page.locator("[data-memory-canvas]").evaluate(svg => {
    const b = svg.getBoundingClientRect();
    for (let y = b.top + 100; y < b.bottom - 65; y += 32) for (let x = b.left + 20; x < b.right - 65; x += 32) {
      if (document.elementFromPoint(x, y)?.hasAttribute("data-memory-field")) return { x, y };
    }
    return null;
  });
}
async function drag(page, from, to) {
  await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 12 }); await page.mouse.up(); await sleep(100);
}
async function pan(page) {
  const point = await blankPoint(page); assert.ok(point, "blank graph background is available for panning");
  const before = await view(page); await drag(page, point, { x: point.x + 45, y: point.y + 25 });
  assert.notEqual(await view(page), before, "real background drag changes graph view");
}
async function previewNode(page, node) {
  await page.mouse.click(node.x, node.y);
  const preview = page.locator(`[data-memory-preview-id="${node.id}"]`);
  await preview.waitFor();
  let previous;
  await until(async () => {
    const current = await box(preview);
    const stable = previous && ["x", "y", "width", "height"].every(key => Math.abs(current[key] - previous[key]) < 0.1);
    previous = current;
    return stable;
  }, "preview finishes measuring and clamping before geometry assertions");
  assert.equal(await page.getByRole("dialog").count(), 0, "node activation must not open Sheet");
  return page.locator("[data-memory-preview]");
}
function record(width, name, detail = {}) { receipt.cases.push({ width, name, passed: true, ...detail }); }
try {
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => resolve(undefined)); }); listening = true;
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ headless: true, ...(process.env.T2_GRAPH_CHROME_PATH ? { executablePath: process.env.T2_GRAPH_CHROME_PATH } : {}) });
  for (const width of [1180, 390]) {
    const fixture = createGraphPreviewFixture();
    await writeFile(resolve(runOutput, `fixture-${width}.json`), JSON.stringify(fixture.state.records, null, 2));
    const touch = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "no-preference",
      hasTouch: touch, recordVideo: { dir: runOutput, size: { width, height: 900 } } });
    await context.addInitScript(({ backend }) => {
      localStorage.setItem("t2_auth_session_v2", JSON.stringify({ version: 2, backendScope: backend, tokenVersion: 1,
        accessToken: "synthetic-access", sessionId: "synthetic-session" }));
      localStorage.setItem("theme", "light");
      window.graphEntryFrames = [];
      const sample = () => {
        const svg = document.querySelector("[data-memory-canvas]");
        const nodes = [...document.querySelectorAll("[data-memory-node]")];
        if (nodes.length) window.graphEntryFrames.push({
          camera: svg?.firstElementChild?.getAttribute("transform"),
          positions: nodes.map(node => node.getAttribute("transform")).join("|"),
        });
        if (window.graphEntryFrames.length < 60) requestAnimationFrame(sample);
      };
      window.startGraphEntrySampling = () => { window.graphEntryFrames = []; requestAnimationFrame(sample); };
      window.startGraphEntrySampling();
    }, { backend });
    await context.route("**/*", route => {
      const url = route.request().url();
      if (url.startsWith(`${backend}/api/`)) return fixture.handle(route).catch(error => { receipt.unexpectedWrites.push(error.message); return route.abort(); });
      if (url.startsWith(origin) || /^(data:|blob:)/.test(url)) return route.continue();
      receipt.externalRequests.push(url.split("?")[0]); return route.abort();
    });
    const page = activePage = await context.newPage(); page.setDefaultTimeout(12000);
    page.on("pageerror", error => receipt.errors.push({ width, message: error.message }));
    page.on("console", message => receipt.console.push({ width, type: message.type(), text: message.text() }));
    await page.goto(`${origin}/memory`, { waitUntil: "domcontentloaded" });
    await until(async () => await page.locator("[data-memory-node]").count() === 33, "33 synthetic nodes render");
    await page.waitForFunction(() => window.graphEntryFrames.length >= 60);
    const entryFrames = await page.evaluate(() => window.graphEntryFrames);
    assert.ok(entryFrames.length >= 30, "sample actual entry frames");
    assert.equal(new Set(entryFrames.map(frame => JSON.stringify(frame))).size, 1, "first painted layout and camera remain stable");
    for (const theme of ["light", "dark"]) {
      await page.evaluate(theme => document.documentElement.classList.toggle("dark", theme === "dark"), theme);
      const cores = await page.locator("[data-memory-node-core]").evaluateAll(elements => elements.map(core => ({
        kind: core.parentElement.dataset.nodeKind, fill: getComputedStyle(core).fill, opacity: getComputedStyle(core).fillOpacity,
      })));
      assert.ok(cores.filter(core => core.kind === "short_term").every(core => core.fill === "none"), `${theme}: short memories are hollow`);
      assert.ok(cores.filter(core => core.kind === "long_term").every(core => core.fill !== "none" && core.opacity === "1"), `${theme}: long memories are solid`);
    }
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    record(width, "first 60 painted frames stable; solid/hollow nodes in both themes");
    const geometry = await nodes(page);
    assert.equal(geometry.filter(node => node.kind === "short_term").length, 11);
    assert.equal(geometry.filter(node => node.kind === "long_term").length, 22);
    const overlaps = [];
    for (let a = 0; a < geometry.length; a++) for (let b = a + 1; b < geometry.length; b++) {
      const x = geometry[a].label, y = geometry[b].label;
      if (Math.min(x.x + x.width, y.x + y.width) - Math.max(x.x, y.x) > 0.75 &&
          Math.min(x.y + x.height, y.y + y.height) - Math.max(x.y, y.y) > 0.75) overlaps.push([geometry[a].id, geometry[b].id]);
    }
    receipt.geometry.push({ width, nodes: geometry, overlaps, edgeCount: await page.locator("[data-memory-edge]").count() });
    const edgeStyles = await page.locator("[data-memory-edge]").evaluateAll(elements => elements.map(edge => {
      const style = getComputedStyle(edge);
      return { key: [Number(edge.dataset.sourceId), Number(edge.dataset.targetId)].sort((a, b) => a - b).join(":"),
        kind: edge.dataset.edgeKind, opacity: Number(style.strokeOpacity), width: Number.parseFloat(style.strokeWidth) };
    }));
    const expectedEdges = new Map(fixture.expectedEdges.map(({ key, kind }) => [key, kind]));
    const tagDegree = new Map();
    for (const { key, kind } of edgeStyles) {
      assert.equal(kind, expectedEdges.get(key), "each edge represents a declared source or a shared tag");
      if (kind === "tag") for (const nodeId of key.split(":")) tagDegree.set(nodeId, (tagDegree.get(nodeId) ?? 0) + 1);
    }
    assert.ok([...tagDegree.values()].every(degree => degree <= 4), "shared-tag lines have at most four neighbors per node");
    const sourceEdges = edgeStyles.filter(edge => edge.kind === "source"), tagEdges = edgeStyles.filter(edge => edge.kind === "tag");
    assert.equal(sourceEdges.length, 10, "all synthetic source relations remain rendered");
    assert.ok(tagEdges.length > 0, "shared-tag relations remain rendered");
    assert.ok(Math.min(...sourceEdges.map(edge => edge.opacity)) > Math.max(...tagEdges.map(edge => edge.opacity)), "source relations have stronger normal contrast");
    assert.ok(Math.min(...sourceEdges.map(edge => edge.width)) > Math.max(...tagEdges.map(edge => edge.width)), "source relations have stronger normal stroke");
    receipt.geometry.push({ width, edgeHierarchy: { sourceCount: sourceEdges.length, tagCount: tagEdges.length, styles: edgeStyles } });
    assert.deepEqual(overlaps, [], "settled rendered label rectangles must not overlap");
    assert.ok(new Set(geometry.map(node => Math.round(node.x / 5))).size > 15, "free x distribution");
    assert.ok(new Set(geometry.map(node => Math.round(node.y / 5))).size > 15, "free y distribution");
    await shot(page, `graph-${width}`); record(width, "33 mixed nodes, group/source edges, free distribution and no label overlap");
    if (touch) {
      const preview = await previewNode(page, await visibleNode(page));
      const openDetail = preview.locator("[data-preview-open-detail]");
      await openDetail.tap();
      const sheet = page.getByRole("dialog");
      await sheet.waitFor();
      const closeSheet = sheet.getByRole("button", { name: "关闭记忆详情", exact: true });
      // Apply the same variables as the Android WebView without changing the graph viewport.
      const insets = { top: 44, right: 16, bottom: 24, left: 12 };
      const bounds = await sheet.evaluate(async (element, area) => {
        for (const [edge, pixels] of Object.entries(area)) element.style.setProperty(`--safe-${edge}`, `${pixels}px`);
        const animations = element.getAnimations();
        const rect = (slot) => element.querySelector(`[data-slot="${slot}"]`).getBoundingClientRect().toJSON();
        // A foldable WebView can present early animation frames for longer than a browser.
        for (const animation of animations) {
          animation.pause();
          animation.currentTime = 0;
        }
        const opening = { sheet: element.getBoundingClientRect().toJSON(), close: rect("sheet-close") };
        for (const animation of animations) animation.play();
        await Promise.all(animations.map(animation => animation.finished));
        return { opening, close: rect("sheet-close"), header: rect("sheet-header"), footer: rect("sheet-footer"),
          width: window.innerWidth, height: window.innerHeight };
      }, insets);
      assert.ok(Math.abs(bounds.opening.sheet.left) < 1 &&
        Math.abs(bounds.opening.sheet.right - bounds.width) < 1, "narrow detail is within the viewport from the first frame");
      assert.ok(bounds.opening.close.left >= insets.left &&
        bounds.opening.close.right <= bounds.width - insets.right, "opening does not push the close target off screen");
      assert.ok(bounds.header.top >= insets.top && bounds.header.left >= insets.left, "detail header clears the Android status bar");
      assert.ok(bounds.close.top >= insets.top && bounds.close.right <= bounds.width - insets.right, "entire close target is inside the safe area");
      assert.ok(bounds.close.width >= 44 && bounds.close.height >= 44, "close target is at least 44 CSS pixels");
      assert.ok(bounds.footer.bottom <= bounds.height - insets.bottom, "detail footer clears the Android navigation area");
      await closeSheet.tap();
      await sheet.waitFor({ state: "hidden" });
      await openDetail.tap();
      await sheet.waitFor();
      const backConsumed = await sheet.evaluate(() => {
        const back = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
        (document.activeElement || document).dispatchEvent(back);
        return back.defaultPrevented;
      });
      assert.ok(backConsumed, "memory details consume the Android Back event");
      await sheet.waitFor({ state: "hidden" });
      assert.equal(await preview.evaluate(element => element.inert), false, "Android Back restores preview interaction");
      await preview.getByRole("button", { name: "关闭记忆预览", exact: true }).tap();
      await preview.waitFor({ state: "hidden" });
      record(width, "Android insets, touch close and Back preserve the memory preview");
    }

    // 只改变相机缩放，不改变图谱节点的世界坐标或触发新数据读取。
    let previousPositions = "";
    const worldPositions = () => page.locator("[data-memory-node]").evaluateAll(elements => elements.map(el => el.getAttribute("transform")).join("|"));
    await until(async () => { const next = await worldPositions(); const stable = next === previousPositions; previousPositions = next; return stable; }, "physics settles before zoom-only checks");
    const settledPositions = await worldPositions(), readsBeforeZoom = fixture.state.httpReads.filter(r => r.path === "/api/memory/dashboard").length;
    for (let step = 1; step <= 4; step++) {
      await page.getByRole("button", { name: "缩小", exact: true }).click();
      const target = 1 / 1.15 ** step;
      await until(async () => Math.abs(Number((await view(page)).match(/scale\(([^)]+)\)/)[1]) - target) < 1e-8, "zoom reaches next label threshold");
      const labels = await page.locator(".memory-node-label").evaluateAll(elements => elements.map(el => ({ opacity: Number(getComputedStyle(el).opacity), visibility: getComputedStyle(el).visibility })));
      const expected = Math.max(0, Math.min(1, (target - 0.6) / 0.2));
      assert.ok(labels.every(label => Math.abs(label.opacity - expected) < 0.001));
      assert.ok(labels.every(label => label.visibility === (target <= 0.6 ? "hidden" : "visible")));
      assert.equal(await worldPositions(), settledPositions, "label fading does not reposition nodes");
      if (step === 2) await shot(page, `fading-${width}`);
    }
    assert.equal(await page.locator("circle[data-memory-node-hit]").count(), 33);
    const hiddenNode = await visibleNode(page);
    const staleHit = await page.locator(`[data-node-id="${hiddenNode.id}"]`).evaluate(el => {
      const point = new DOMPoint(80, 0).matrixTransform(el.getScreenCTM());
      return document.elementFromPoint(point.x, point.y)?.closest("[data-memory-node]") === el;
    });
    assert.equal(staleHit, false, "invisible title area no longer selects its node");
    await shot(page, `nodes-only-${width}`);
    const compactPreview = await previewNode(page, hiddenNode);
    assert.ok((await compactPreview.innerText()).includes(fixture.state.records.find(r => r.id === hiddenNode.id).summary));
    await compactPreview.getByRole("button", { name: "关闭记忆预览", exact: true }).click();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await shot(page, `nodes-only-dark-${width}`);
    await page.getByRole("button", { name: "重置视角", exact: true }).click();
    assert.equal(await page.locator("rect[data-memory-node-hit]").count(), 33);
    assert.ok(await page.locator(".memory-node-label").evaluateAll(elements => elements.every(el => getComputedStyle(el).visibility === "visible" && Number(getComputedStyle(el).opacity) === 1)));
    await shot(page, `graph-dark-${width}`);
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await page.emulateMedia({ reducedMotion: "no-preference" });
    assert.equal(fixture.state.httpReads.filter(r => r.path === "/api/memory/dashboard").length, readsBeforeZoom);
    record(width, "zoom fades labels, removes invisible hits, preserves positions/reads and preview; dark/reduced motion reset");
    let node = await visibleNode(page), preview = await previewNode(page, node);
    const initial = await box(preview), stage = await box(page.locator('[aria-label="记忆关系图谱"]'));
    const nearDistance = Math.hypot(Math.max(initial.x - node.x, node.x - initial.x - initial.width, 0), Math.max(initial.y - node.y, node.y - initial.y - initial.height, 0));
    assert.ok(initial.width <= Math.min(360, stage.width - 20), "preview is compact within graph");
    assert.ok(nearDistance <= Math.max(170, initial.height), "preview opens near selected visible node");
    assert.ok(initial.x >= stage.x + 10 && initial.y >= stage.y + 10 && initial.x + initial.width <= stage.x + stage.width - 10 && initial.y + initial.height <= stage.y + stage.height - 10);
    await shot(page, `preview-${width}`); record(width, "click opens nearby compact region, no Sheet", { id: node.id, preview: roundBox(initial), distance: nearDistance });
    const reheatNode = await visibleNode(page, [node.id]);
    await drag(page, reheatNode, { x: reheatNode.x - 40, y: reheatNode.y + 20 });
    const tickStart = await nodes(page); await sleep(300); const tickEnd = await nodes(page);
    const tickMoved = tickEnd.filter((item, index) => item.transform !== tickStart[index].transform).map(item => item.id);
    assert.ok(tickMoved.length > 0, "real node drag reheats simulation and subsequent ticks move nodes");
    sameBox(initial, await box(preview), "observed physics ticks do not move preview");
    await pan(page); sameBox(initial, await box(preview), "pan does not move preview");
    const controls = await box(page.locator(".memory-graph-controls"));
    assert.ok(initial.y + initial.height <= controls.y - 10, "preview leaves graph controls unobscured");
    const zoomStartScale = Number((await view(page)).match(/scale\(([^)]+)\)/)[1]);
    await page.getByRole("button", { name: "缩小", exact: true }).click();
    await until(async () => Math.abs(Number((await view(page)).match(/scale\(([^)]+)\)/)[1]) - zoomStartScale / 1.15) < 1e-8, "zoom animation reaches its target before testing independent preview drag");
    sameBox(initial, await box(preview), "zoom does not move preview");
    record(width, "preview remains fixed during observed simulation ticks and real pan/zoom", { reheatNode: reheatNode.id, tickMoved });
    const beforeDragView = await view(page), handle = preview.locator("[data-popover-drag-handle]");
    const header = await box(handle);
    await drag(page, { x: header.x + header.width / 2, y: header.y + header.height / 2 }, { x: stage.x + 2, y: stage.y + 2 });
    const moved = await box(preview);
    assert.ok(Math.abs(moved.x - initial.x) + Math.abs(moved.y - initial.y) > 10, "title drag moves preview");
    assert.equal(await view(page), beforeDragView, "title drag must not pan graph");
    assert.ok(moved.x >= stage.x + 10 && moved.y >= stage.y + 10 && moved.x + moved.width <= stage.x + stage.width - 10 && moved.y + moved.height <= stage.y + stage.height - 10, "drag clamps preview to graph boundary");
    assert.ok(moved.y + moved.height <= controls.y - 10, "dragged preview keeps controls unobscured");
    record(width, "title drag moves/clamps preview without graph pan", { before: roundBox(initial), after: roundBox(moved) });
    const detailView = await view(page), detailPreview = await box(preview);
    await preview.locator("[data-preview-open-detail]").click();
    const dialog = page.getByRole("dialog"); await dialog.waitFor();
    await until(async () => {
      const bounds = await dialog.boundingBox();
      const settled = await dialog.evaluate(element => {
        const transform = getComputedStyle(element).transform;
        if (transform === "none") return true;
        const matrix = new DOMMatrixReadOnly(transform); return Math.abs(matrix.m41) <= 1 && Math.abs(matrix.m42) <= 1;
      });
      return settled && bounds && bounds.x >= -1 && bounds.x + bounds.width <= width + 1;
    }, "detail Sheet finishes entering the visible viewport");
    assert.ok((await dialog.innerText()).includes(fixture.state.records.find(record => record.id === node.id).content.trim()), "Sheet reads selected full content");
    assert.equal(await preview.getAttribute("aria-hidden"), "true", "covered preview is hidden from assistive technology");
    assert.equal(await preview.evaluate(element => element.inert), true, "covered preview cannot receive keyboard focus");
    await dialog.getByRole("button", { name: "纠正记忆", exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.matches('[data-memory-summary-editor][aria-label="记忆摘要"]'));
    receipt.geometry.push({ width, detailSheet: roundBox(await box(dialog)) });
    await shot(page, `detail-${width}`);
    await page.getByRole("button", { name: "关闭记忆详情", exact: true }).click(); await dialog.waitFor({ state: "hidden" });
    await until(() => preview.locator("[data-preview-open-detail]").evaluate(el => el === document.activeElement), "close returns focus to details trigger");
    await until(async () => {
      const current = await box(preview);
      return ["x", "y", "width", "height"].every(key => Math.abs(current[key] - detailPreview[key]) <= 1.25);
    }, "detail exit restores preview geometry after modal layout settles");
    assert.equal(await preview.getAttribute("data-memory-preview-id"), String(node.id));
    assert.equal(await preview.evaluate(element => element.inert), false, "closing details restores preview interaction");
    sameBox(detailPreview, await box(preview), "close restores same preview position");
    assert.equal(await view(page), detailView, "close preserves graph view");
    record(width, "explicit detail Sheet and close preserve selection, preview, graph view and focus");
    const another = await visibleNode(page, [node.id]);
    preview = await previewNode(page, another);
    assert.ok((await preview.innerText()).includes(fixture.state.records.find(record => record.id === another.id).summary));
    assert.equal(await preview.getAttribute("data-memory-preview-id"), String(another.id));
    record(width, "another visible node replaces preview content", { first: node.id, second: another.id });
    const switchHandle = await box(preview.locator("[data-popover-drag-handle]"));
    await page.mouse.move(switchHandle.x + 30, switchHandle.y + switchHandle.height / 2);
    await page.mouse.down(); await page.mouse.move(switchHandle.x + 45, switchHandle.y + switchHandle.height / 2 + 10);
    const switchedId = node.id;
    await page.locator(`[data-memory-node][data-node-id="${switchedId}"]`).focus();
    await page.keyboard.press("Enter");
    await page.locator(`[data-memory-preview-id="${switchedId}"]`).waitFor();
    const switchedBox = await box(preview);
    await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2, { steps: 4 }); await page.mouse.up();
    assert.equal(await preview.getAttribute("data-memory-preview-id"), String(switchedId), "old drag cannot restore previous selection");
    sameBox(switchedBox, await box(preview), "old drag cannot move newly selected preview");
    record(width, "selection during captured preview drag cancels old anchor", { from: another.id, to: switchedId });
    await preview.getByRole("button", { name: "关闭记忆预览", exact: true }).click();
    await page.getByRole("button", { name: "重置视角", exact: true }).click();
    node = await visibleNode(page);
    if (width === 390) {
      const touch = await context.newCDPSession(page);
      const beforeTouch = await view(page);
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: node.x, y: node.y }] });
      await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: node.x + 54, y: node.y + 25 }] });
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      assert.notEqual(await view(page), beforeTouch, "a fast swipe that starts on a node pans the graph");
      assert.equal(await page.locator("[data-memory-preview]").count(), 0, "the swipe does not select the node");
      await page.getByRole("button", { name: "重置视角", exact: true }).click();
      node = await visibleNode(page);
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: node.x, y: node.y }] });
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.locator(`[data-memory-preview-id="${node.id}"]`).waitFor();
      await page.getByRole("button", { name: "重置视角", exact: true }).click();
      node = await visibleNode(page);
      const heldView = await view(page);
      const heldNode = page.locator(`[data-node-id="${node.id}"]`);
      const heldPosition = await heldNode.getAttribute("transform");
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: node.x, y: node.y }] });
      const down = await page.evaluate(() => performance.now());
      await page.waitForFunction(start => performance.now() - start >= 320, down);
      await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: node.x + 48, y: node.y + 22 }] });
      await page.waitForFunction(({ id, position }) => document.querySelector(`[data-node-id="${id}"]`)?.getAttribute("transform") !== position,
        { id: node.id, position: heldPosition });
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await touch.detach();
      assert.equal(await view(page), heldView, "a held touch moves the selected node without panning");
      assert.equal(await page.locator("[data-memory-preview]").count(), 0, "the held drag does not activate the preview");
      record(width, "touch tap previews, quick swipe pans, and long press moves a node");
      node = await visibleNode(page);
    }
    const nodeView = await view(page), nodeBefore = (await nodes(page)).find(item => item.id === node.id);
    await drag(page, node, { x: node.x + 65, y: node.y + 35 });
    assert.equal(await page.locator("[data-memory-preview]").count(), 0, "node drag must not open preview");
    assert.equal(await page.getByRole("dialog").count(), 0, "node drag must not open Sheet");
    assert.equal(await view(page), nodeView, "node drag must not pan graph");
    const nodeAfter = (await nodes(page)).find(item => item.id === node.id);
    assert.notEqual(nodeBefore.transform, nodeAfter.transform, "actual pointer drag moves node");
    await pan(page); const beforeZoom = await view(page);
    const beforeZoomScale = Number(beforeZoom.match(/scale\(([^)]+)\)/)[1]);
    await page.getByRole("button", { name: "放大", exact: true }).click();
    await until(async () => Math.abs(Number((await view(page)).match(/scale\(([^)]+)\)/)[1]) - beforeZoomScale * 1.15) < 1e-8, "zoom-in animation reaches its target");
    assert.notEqual(await view(page), beforeZoom);
    record(width, "node drag suppresses activation and graph remains pannable/zoomable");
    await page.getByRole("button", { name: "重置视角", exact: true }).click();
    const keyNode = page.locator(`[data-memory-node][data-node-id="${another.id}"]`);
    assert.equal(await page.locator('[data-memory-node][tabindex="0"]').count(), 1);
    await keyNode.focus();
    const isLeft = (await nodes(page)).some(item => item.id !== another.id && item.x < another.x);
    await page.keyboard.press(isLeft ? "ArrowLeft" : "ArrowRight");
    assert.notEqual(await page.locator(":focus").getAttribute("data-node-id"), String(another.id));
    assert.equal(await page.locator('[data-memory-node][tabindex="0"]').count(), 1);
    await keyNode.focus(); await page.keyboard.press("Enter");
    preview = page.locator("[data-memory-preview]"); await preview.waitFor();
    await until(() => preview.locator("[data-preview-open-detail]").evaluate(el => el === document.activeElement), "Enter gives focus to details action");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await preview.getByRole("button", { name: "关闭记忆预览", exact: true }).evaluate(el => el === document.activeElement), true, "reverse Tab reaches close action");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await preview.locator("[data-popover-drag-handle]").evaluate(el => el === document.activeElement), true, "title handle is keyboard reachable");
    await page.keyboard.press("Tab"); await page.keyboard.press("Tab");
    assert.equal(await preview.locator("[data-preview-open-detail]").evaluate(el => el === document.activeElement), true, "Tab reaches details action");
    await page.keyboard.press("Enter"); await page.getByRole("dialog").waitFor();
    await page.getByRole("button", { name: "关闭记忆详情", exact: true }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await until(() => preview.locator("[data-preview-open-detail]").evaluate(el => el === document.activeElement), "detail exit restores preview focus before Escape");
    await page.keyboard.press("Escape"); await preview.waitFor({ state: "hidden" });
    assert.equal(await keyNode.evaluate(el => el === document.activeElement), true, "Escape returns focus to selected node");
    await page.keyboard.press("Space"); await preview.waitFor();
    await until(() => preview.locator("[data-preview-open-detail]").evaluate(el => el === document.activeElement), "Space gives focus to details action before Escape");
    assert.equal(await page.getByRole("dialog").count(), 0, "Space opens only preview");
    await page.keyboard.press("Escape"); await preview.waitFor({ state: "hidden" });
    record(width, "Enter/Space preview, Tab details focus, explicit keyboard detail and Escape return");
    fixture.state.records = fixture.state.records.slice(0, 3);
    await page.reload({ waitUntil: "domcontentloaded" });
    await until(async () => await page.locator("[data-memory-node]").count() === 3, "small graph renders");
    await page.waitForFunction(() => window.graphEntryFrames.length >= 60);
    assert.equal(await page.evaluate(() => new Set(window.graphEntryFrames.map(frame => JSON.stringify(frame))).size), 1,
      "refresh presents stable small graph from first frame");
    await shot(page, `small-graph-${width}`);
    record(width, "three-node graph remains usable at default zoom");
    await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: /联络/ }).click();
    await until(async () => await page.locator("[data-memory-node]").count() === 0, "leave memory page");
    await page.evaluate(() => window.startGraphEntrySampling());
    await page.goBack();
    await until(async () => await page.evaluate(() => window.graphEntryFrames.length >= 60), "sample re-entry frames");
    assert.equal(await page.evaluate(() => new Set(window.graphEntryFrames.map(frame => JSON.stringify(frame))).size), 1,
      "return navigation presents stable graph from first frame");
    record(width, "refresh and return navigation have no entry layout drift");
    receipt.fixtures.push({ width, records: fixture.state.records.length, requests: fixture.state.requests, httpReads: fixture.state.httpReads, writes: fixture.state.writes });
    assert.deepEqual(fixture.state.writes, []);
    await context.close(); activePage = null;
  }
  assert.deepEqual(receipt.errors, []); assert.deepEqual(receipt.unexpectedWrites, []); assert.deepEqual(receipt.externalRequests, []);
  assert.deepEqual(await manifest(build), files, "compiled build remains unchanged during browser run");
  receipt.passed = true;
} catch (error) {
  receipt.passed = false; receipt.failure = { message: error.message, stack: error.stack };
  if (activePage && !activePage.isClosed()) receipt.failure.dom = await activePage.evaluate(() => {
    const bounds = selector => { const element = document.querySelector(selector); if (!element) return null;
      const box = element.getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, height: box.height, style: element.getAttribute("style") }; };
    return { stage: bounds(".memory-graph-stage"), preview: bounds("[data-memory-preview]"),
      dialog: bounds('[role="dialog"]'), bodyStyle: document.body.getAttribute("style"),
      activeElement: document.activeElement?.outerHTML.slice(0, 600), view: document.querySelector("[data-memory-canvas] > g")?.getAttribute("transform") };
  }).catch(() => null);
  if (activePage && !activePage.isClosed()) await shot(activePage, "failure").catch(() => {});
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (listening) await new Promise(resolve => server.close(resolve));
  receipt.cleanup = { browserClosed: !browser?.isConnected(), ownedServerStopped: !server.listening };
  receipt.finishedAt = new Date().toISOString();
  await writeFile(resolve(runOutput, "receipt.json"), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify({ passed: receipt.passed, cases: receipt.cases.length, failure: receipt.failure?.message, runOutput, cleanup: receipt.cleanup }));
}
