// Actual compiled SPA A/B, with synthetic HTTP/account data only; no real provider, mail or DB.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createLifeSourceFixture } from "./life-source-details.fixture.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const verifyCommit = process.env.T2_CLIENT_VERIFY_COMMIT;
if (verifyCommit !== undefined && !/^[0-9a-f]{40}$/.test(verifyCommit)) throw new Error("T2_CLIENT_VERIFY_COMMIT requires a full lowercase commit");
const outputBase = resolve(process.env.T2_CLIENT_VERIFY_OUTPUT || resolve(root, `output/playwright/client-version-notice${verifyCommit ? "/verify-current" : ""}`));
const output = verifyCommit ? outputBase : resolve(outputBase, `run-${new Date().toISOString().replaceAll(/[:.]/g, "-")}`);
let origin;
const A = "a".repeat(40), B = "b".repeat(40);
const currentBuild = resolve(process.env.T2_CLIENT_VERIFY_BUILD_DIR || resolve(root, "build-game-app/client"));
if (verifyCommit && (output === currentBuild || output.startsWith(`${currentBuild}/`))) {
  throw new Error("Verification output must be outside the production SPA directory");
}
const roots = verifyCommit ? { [verifyCommit]: currentBuild, [A]: currentBuild, [B]: currentBuild }
  : { [A]: resolve(output, "build-a"), [B]: resolve(output, "build-b") };
const receipt = { mode: verifyCommit ? "verify existing compiled SPA bytes with synthetic HTTP/auth" : "compiled SPA with synthetic HTTP/auth", syntheticBuildIdentities: verifyCommit ? null : { A, B },
  output, cases: [], errors: [], warnings: [], syntheticTypingWrites: 0, unexpectedWrites: [], externalRequests: [], assetHttp: [], cleanup: {} };
await mkdir(output, { recursive: true });
async function buildManifest(directory) {
  const hashes = {};
  async function visit(folder) {
    for (const item of (await readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = resolve(folder, item.name);
      if (item.isDirectory()) await visit(file);
      else hashes[file.slice(directory.length + 1)] = createHash("sha256").update(await readFile(file)).digest("hex");
    }
  }
  await visit(directory); return hashes;
}
const originalManifest = verifyCommit ? await buildManifest(currentBuild) : null;
if (originalManifest) {
  assert.match(originalManifest["index.html"] || "", /^[0-9a-f]{64}$/, "existing build requires index.html");
  const manifestText = JSON.stringify({ files: originalManifest }, null, 2) + "\n";
  const manifestPath = resolve(output, "frozen-spa-manifest.json");
  await writeFile(manifestPath, manifestText);
  Object.assign(receipt, { source_build_path: currentBuild, frozen_spa_manifest_path: manifestPath,
    frozen_spa_manifest_sha256: createHash("sha256").update(manifestText).digest("hex"), index_sha256: originalManifest["index.html"] });

}
for (const commit of verifyCommit ? [] : [A, B]) {
  // Two public compile-time defaults create actual different lazy chunks; runtime HTTP stays on the local fixture.
  const env = { ...process.env, T2_BUILD_COMMIT: commit, VITE_T2_BACKEND_URL: `${origin}/compiled-${commit[0]}` };
  let log;
  try { log = execFileSync("npm", ["run", "build"], { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
  catch (error) {
    await writeFile(resolve(output, `build-${commit[0]}-failed.log`), `${error.stdout || ""}\n${error.stderr || ""}`); throw error;
  }
  await writeFile(resolve(output, `build-${commit[0]}.log`), log);
  await cp(resolve(root, "build-game-app/client"), roots[commit], { recursive: true });

}
let active = verifyCommit || A, published = verifyCommit ? (verifyCommit === B ? "c".repeat(40) : B) : A, documents = 0, metadataReads = 0;
const streams = new Map();
let sequence = 0;
const server = createServer(async (request, response) => {
  const path = new URL(request.url, origin).pathname;
  response.setHeader("Cache-Control", "no-store");
  if (path === "/t2-config.json") {
    response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ backendPath: origin })); return;
  }
  if (path === "/t2-build-version.json") {
    metadataReads++; response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ component: "frontend", commit: published })); return;
  }
  if (path === "/api/events/stream") {
    const id = ++sequence;
    response.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" });
    response.write("event: connected\ndata: {}\n\n");
    streams.set(id, response); response.on("close", () => streams.delete(id)); return;
  }
  const mime = { ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".html": "text/html" };
  for (const directory of [roots[active]]) {
    const file = resolve(directory, `.${path}`);
    if (!file.startsWith(`${directory}/`)) continue;
    try {
      const bytes = await readFile(file);
      if (path.startsWith("/assets/")) receipt.assetHttp.push({ active, path, status: 200, servedRoot: directory });
      response.setHeader("Content-Type", mime[extname(file)] || "application/octet-stream"); response.end(bytes); return;
    } catch {}
  }
  if (path.startsWith("/assets/")) { receipt.assetHttp.push({ active, path, status: 404, servedRoot: roots[active] }); response.writeHead(404).end("Not found"); return; }
  documents++; response.setHeader("Content-Type", "text/html"); response.end(await readFile(resolve(roots[active], "index.html")));
});
await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => resolve(undefined)); });
const address = server.address();
assert.ok(address && typeof address !== "string");
origin = `http://127.0.0.1:${address.port}`;
let browser;
/** @type {import("playwright").Page | undefined} */
let lastPage;
async function until(check, message) {
  for (let attempt = 0; attempt < 100; attempt++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
  throw new Error(message);
}
async function showIdentity(page, commit) {
  await page.getByText("查看版本", { exact: true }).click();
  const notice = page.getByRole("complementary", { name: "客户端版本更新", exact: true });
  const actual = await notice.getByText("本标签页正在运行的客户端版本", { exact: false }).locator("code").innerText();
  assert.equal(actual, commit); return actual;
}
async function fixturePage(width) {
    const fixture = createLifeSourceFixture();
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    await context.addInitScript(({ origin }) => {
      localStorage.setItem("t2_auth_session_v2", JSON.stringify({ version: 2, backendScope: origin, tokenVersion: 1,
        accessToken: "synthetic-access", sessionId: "synthetic-session" }));
      localStorage.setItem("theme", "light");
    }, { origin });
    await context.route("**/*", route => {
      const url = route.request().url();
      if (url.startsWith(`${origin}/api/chat/typing`)) {
        receipt.syntheticTypingWrites++;
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ code: 200, data: {} }) });
      }
      if (url.startsWith(origin) && new URL(url).pathname === "/api/access/me") {
        return route.fulfill({ json: { code: 200, data: {
          permissions: ["chat.view", "chat.send", "memories.view", "roles.view", "profile.view", "profile.manage"],
          menus: [],
        } } });
      }
      if (url.startsWith(origin) && new URL(url).pathname === "/api/auth/sessions") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ code: 200, data: [] }) });
      if (url.startsWith(`${origin}/api/`) && new URL(url).pathname !== "/api/events/stream") {
        return fixture.handle(route).catch(error => { receipt.unexpectedWrites.push(error.message); return route.abort(); });
      }
      if (url.startsWith(origin) || /^(data:|blob:)/.test(url)) return route.continue();
      receipt.externalRequests.push(url.split("?")[0]); return route.abort();
    });
    const page = lastPage = await context.newPage(); page.setDefaultTimeout(12000);
    const requested = []; page.on("request", request => requested.push(new URL(request.url()).pathname));
    page.on("pageerror", error => receipt.errors.push(error.message));
    page.on("console", message => { if (message.type() === "warning") receipt.warnings.push(message.text()); });
    return { context, page, requested };
}
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.T2_VERSION_NOTICE_CHROME_PATH });
  if (verifyCommit) {
    const { context, page } = await fixturePage(1180);
    await page.goto(`${origin}/chat`, { waitUntil: "domcontentloaded" });
    await page.getByRole("textbox", { name: "聊天输入", exact: true }).waitFor();
    await page.getByRole("complementary", { name: "客户端版本更新", exact: true }).waitFor();
    const actual = await showIdentity(page, verifyCommit);
    Object.assign(receipt, { loaded_client_commit: actual, loaded_identity_read_from_notice_dom: true,
      published_metadata_fixture_commit: published,
      published_metadata_fixture_scope: "Only this local Node response activates the notice; source production SPA bytes are not edited." });
    assert.notEqual(actual, published);
    assert.deepEqual(await buildManifest(currentBuild), originalManifest);
    receipt.source_build_before_after_equal = true;
    await page.screenshot({ path: resolve(output, "loaded-client-identity.png") });
    await context.close();
  } else for (const width of [1180, 390]) {
    active = A; published = A;
    const { context, page } = await fixturePage(width);
    await page.goto(`${origin}/chat?draft=a%2Fb#compose`, { waitUntil: "domcontentloaded" });
    const composer = page.getByRole("textbox", { name: "聊天输入", exact: true });
    await composer.fill("合成未发送草稿：请留在原标签页。");
    await until(() => streams.size > 0, "synthetic account SSE remains open");
    const oldStreams = [...streams.keys()];
    const initialDocuments = documents;
    assert.equal(new URL(page.url()).pathname, "/chat");
    active = B; published = B;
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await page.getByRole("complementary", { name: "客户端版本更新", exact: true }).waitFor();
    await showIdentity(page, A);
    assert.equal(await composer.inputValue(), "合成未发送草稿：请留在原标签页。");
    assert.equal(documents, initialDocuments, "detection does not reload the resident A document");
    assert.ok(oldStreams.every(id => streams.has(id)), "version detection does not abort the existing SSE");
    const beforeStorage = await page.evaluate(() => ({ ...localStorage }));
    const expectedUrl = page.url();
    const link = page.getByRole("link", { name: "在新标签页打开已发布版本", exact: true });
    assert.equal(await link.getAttribute("href"), expectedUrl);
    assert.equal(await link.getAttribute("target"), "_blank");
    assert.equal(await link.getAttribute("rel"), "noopener");
    const bounds = await page.getByRole("complementary", { name: "客户端版本更新", exact: true }).boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= 900,
      "the expanded notice is fully within the viewport before any action auto-scrolls it");
    assert.equal(await page.getByRole("complementary", { name: "客户端版本更新", exact: true }).evaluate(node => getComputedStyle(node).position), "fixed");
    await page.screenshot({ path: resolve(output, `notice-${width}.png`) });
    const popupPromise = context.waitForEvent("page"); await link.click(); const popup = await popupPromise;
    await popup.waitForLoadState("domcontentloaded"); await popup.getByRole("textbox", { name: "聊天输入", exact: true }).waitFor();
    assert.equal(popup.url(), expectedUrl);
    assert.equal(await popup.evaluate(() => window.opener), null);
    assert.equal(await composer.inputValue(), "合成未发送草稿：请留在原标签页。");
    assert.ok(oldStreams.every(id => streams.has(id)), "opening the new document preserves the original stream");
    assert.equal(await page.getByRole("complementary", { name: "客户端版本更新", exact: true }).count(), 1);
    assert.equal(await popup.getByRole("complementary", { name: "客户端版本更新", exact: true }).count(), 0);
    // Make the new B client independently reveal its compiled identity under a rollback advertisement.
    published = A;
    await popup.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await popup.getByRole("complementary", { name: "客户端版本更新", exact: true }).waitFor();
    await showIdentity(popup, B);
    assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), beforeStorage);
    await popup.screenshot({ path: resolve(output, `new-client-${width}.png`) });
    receipt.cases.push({ width, trigger: "pageshow event", loadedOld: A, loadedNew: B,
      sameUrl: expectedUrl.replace(origin, ""), oldDraftPreserved: true, oldSsePreserved: true, storagePreserved: true,
      newDocumentOpenerNull: true, rollbackDetected: true });
    await context.close(); await until(() => streams.size === 0, "all owned browser SSE closed");
  }
  for (const width of verifyCommit ? [] : [1180, 390]) {
    active = B; published = B;
    const { context, page } = await fixturePage(width);
    await page.goto(`${origin}/profile`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "编辑资料", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "编辑个人资料", exact: true });
    await dialog.getByRole("textbox").first().fill("合成未保存编辑");
    published = A;
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    const notice = page.getByRole("complementary", { name: "客户端版本更新", exact: true, includeHidden: true });
    await notice.waitFor({ state: "attached" });
    assert.equal(await dialog.getByRole("textbox").first().inputValue(), "合成未保存编辑");
    assert.ok(await notice.evaluate(node => Number(getComputedStyle(node).zIndex)) < await dialog.evaluate(node => Number(getComputedStyle(node).zIndex)));
    const close = dialog.getByRole("button", { name: "关闭弹窗", exact: true });
    assert.ok(await close.evaluate(node => {
      const bounds = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
    }), "real modal close control remains on top and receives pointer input");
    assert.ok(await notice.evaluate(node => {
      const box = node.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return hit?.closest('[data-slot="dialog-overlay"], [role="dialog"]') != null;
    }), "编辑时，点更新提示原来的位置应落在弹窗或遮罩上");
    await page.screenshot({ path: resolve(output, `modal-update-${width}.png`) });
    await close.click();
    await page.getByRole("button", { name: "放弃修改", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "稍后", exact: true }).click();
    await page.getByRole("button", { name: "版本已变化 · 查看", exact: true }).waitFor();
    receipt.cases.push({ case: "real Profile modal during version change", width, unsavedInputPreserved: true,
      noticeBelowModal: true, modalCloseReceivesPointer: true, closeSucceeded: true, collapsedEntryAfterClose: true });
    await context.close();
  }
  assert.deepEqual(receipt.errors, []); assert.deepEqual(receipt.unexpectedWrites, []); assert.deepEqual(receipt.externalRequests, []);
  receipt.status = "passed"; receipt.metadataReads = metadataReads; receipt.realProviderCalls = 0;
} catch (error) {
  receipt.status = "failed"; receipt.failure = error.message;
  if (lastPage && !lastPage.isClosed()) await lastPage.screenshot({ path: resolve(output, "failure.png") }).catch(() => {});
  throw error;
}
finally {
  await browser?.close();
  for (const stream of streams.values()) stream.end();
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  receipt.cleanup = { browserClosed: true, ownedServerStopped: !server.listening, ownedSseCount: streams.size };
  if (originalManifest) {
    receipt.production_spa_bytes_unmodified = JSON.stringify(await buildManifest(currentBuild)) === JSON.stringify(originalManifest);
    if (!receipt.production_spa_bytes_unmodified) {
      receipt.status = "failed"; receipt.failure = "verifying loaded identity mutated the production SPA";
    }
  }
  await writeFile(resolve(output, "receipt.json"), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify(receipt));
  assert.notEqual(receipt.production_spa_bytes_unmodified, false, "verifying loaded identity must not mutate the production SPA");
}
