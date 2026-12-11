// Browser plugin unavailable; actual compiled routes with controlled HTTP I/O.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createLifeSourceFixture } from "./life-source-details.fixture.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = process.env.T2_MEMORY_SOURCE_OUTPUT || `${root}/output/playwright/life-source-details`;
await mkdir(output, { recursive: true });
const build = resolve(root, "build-game-app/client");
const index = await readFile(resolve(build, "index.html"));
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://127.0.0.1").pathname;
  if (path === "/t2-config.json") { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ backendPath: origin })); return; }
  const file = resolve(build, `.${path}`);
  if (!file.startsWith(`${build}/`) && file !== build) { response.writeHead(403).end(); return; }
  const mime = { ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".html": "text/html" };
  try {
    const bytes = await readFile(file);
    response.setHeader("Content-Type", mime[extname(file)] || "application/octet-stream");
    response.end(bytes);
  } catch {
    if (extname(path)) { response.writeHead(404).end(); return; }
    response.setHeader("Content-Type", "text/html");
    response.end(index);
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
let browser, page, fixture;
const receipt = { mode: "actual /memory and /chat UI with synthetic HTTP", cases: [], errors: [], warnings: [], unexpectedWrites: [], externalRequests: [], cleanup: {} };
async function until(check, message) {
  for (let attempt = 0; attempt < 100; attempt++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error(message);
}
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.T2_MEMORY_SOURCE_CHROME_PATH });
  for (const width of [1180, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    fixture = createLifeSourceFixture();
    await context.addInitScript(({ backend }) => {
      localStorage.setItem("t2_auth_session_v2", JSON.stringify({ version: 2, backendScope: backend, tokenVersion: 1,
        accessToken: "synthetic-access", sessionId: "synthetic-session" }));
      localStorage.setItem("theme", "light");
    }, { backend: origin });
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin === origin && url.pathname.startsWith("/api/")) {
        return fixture.handle(route).catch(error => { receipt.unexpectedWrites.push(error.message); return route.abort(); });
      }
      if (url.origin === origin || ["data:", "blob:"].includes(url.protocol)) return route.continue();
      receipt.externalRequests.push(`${url.origin}${url.pathname}`); return route.abort();
    });
    page = await context.newPage(); page.setDefaultTimeout(12000);
    page.on("pageerror", error => receipt.errors.push(error.message));
    page.on("console", message => { if (message.type() === "warning") receipt.warnings.push(message.text()); });
    await page.goto(`${origin}/memory`, { waitUntil: "domcontentloaded" });
    const openMemory = async () => {
      const memory = page.getByRole("button", { name: /^预览.*合成阳台生活记录$/ });
      await memory.press("Enter");
      await page.getByRole("button", { name: "查看详情", exact: true }).click();
      await page.getByRole("button", { name: "查看来源", exact: true }).click();
    };
    const closeMemory = async () => {
      const close = page.getByRole("button", { name: "关闭记忆详情", exact: true });
      await close.click();
      await close.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "关闭记忆预览", exact: true }).click();
    };
    assert.equal(fixture.state.materialReads.length, 0);
    await openMemory();
    await page.getByText("合成冻结资料摘录", { exact: true }).waitFor();
    await page.getByText("展开记忆正文", { exact: true }).click();
    assert.ok(await page.getByText("合成冻结资料完整正文。".repeat(30), { exact: true }).isVisible());
    await page.getByRole("button", { name: "加载更多来源记忆", exact: true }).click();
    await page.getByText("来源记忆版本已变化，无法核对当时的资料。", { exact: true }).waitFor();
    assert.equal(fixture.state.materialReads[1].snapshot, "synthetic-material-snapshot");
    assert.equal(fixture.state.materialReads[1].after_index, "2");
    assert.equal(fixture.state.requests.some(path => /provenance\/messages/.test(path)), false);
    receipt.cases.push({ width, case: "on-demand frozen content, anonymous unavailable reasons and snapshot pagination", passed: true });
    await closeMemory();
    for (const mode of ["unverifiable", "empty", "503", "404", "409"]) {
      fixture.state.mode = mode; await openMemory();
      const text = { empty: "这条记忆没有登记来源记忆资料。",
        unverifiable: "来源记忆的当时修订无法可靠核查，暂不展示资料。",
        "503": "来源记忆资料请求失败，可以重试。", "404": "记忆已不存在或不再允许查看。", "409": "记忆或可查看的来源已变化，请重新打开详情。" }[mode];
      await page.getByText(text, { exact: true }).waitFor();
      if (mode === "unverifiable") {
        assert.equal(await page.getByRole("list", { name: "已有记忆资料", exact: true }).count(), 0);
        assert.equal(await page.getByText("合成冻结资料摘录", { exact: true }).count(), 0);
        assert.equal(await page.getByText("合成冻结资料完整正文。".repeat(30), { exact: true }).count(), 0);
        await page.getByText(text, { exact: true }).scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${output}/memory-${width}.png` });
      }
      if (mode === "503") { fixture.state.mode = "available"; await page.getByRole("button", { name: "重试来源记忆请求", exact: true }).click(); await page.getByText("合成冻结资料摘录", { exact: true }).waitFor(); }
      await closeMemory();
    }
    receipt.cases.push({ width, case: "unverifiable snapshot/empty/503 retry/404/409 remain distinct", passed: true });
    fixture.state.mode = "available"; fixture.state.materialDelay = true;
    await openMemory(); await until(() => fixture.state.materialPending.length === 1, "pending material read"); await closeMemory();
    fixture.state.materialDelay = false; await openMemory(); await page.getByText("合成冻结资料摘录", { exact: true }).waitFor();
    fixture.state.mode = "empty";
    for (const finish of fixture.state.materialPending.splice(0)) await finish().catch(() => {});
    assert.equal(await page.getByText("这条记忆没有登记来源记忆资料。", { exact: true }).count(), 0);
    receipt.cases.push({ width, case: "close and ABA reopen reject old response", passed: true });
    await closeMemory(); fixture.state.mode = "available";
    await page.goto(`${origin}/chat`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "打开记忆与日记", exact: true }).click();
    await page.getByRole("link", { name: "查看来源与管理", exact: true }).first().click();
    await page.waitForURL(url => url.pathname === "/memory" && url.searchParams.get("memory_id") === String(fixture.state.records[0].id));
    await page.getByRole("button", { name: "查看来源", exact: true }).click();
    await page.getByText("合成冻结资料摘录", { exact: true }).waitFor();
    await page.screenshot({ path: `${output}/continuity-${width}.png` });
    receipt.cases.push({ width, case: "actual chat continuity management shares materials panel", passed: true });
    await context.close();
  }
  assert.deepEqual(receipt.errors, []); assert.deepEqual(receipt.unexpectedWrites, []); assert.deepEqual(receipt.externalRequests, []);
} catch (error) {
  receipt.failure = { message: error.message, path: page ? new URL(page.url()).pathname : null,
    requests: fixture?.state.requests, body: await page?.locator("body").innerText() };
  await page?.screenshot({ path: `${output}/failure.png` }).catch(() => {});
  throw error;
}
finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  receipt.cleanup = { browserClosed: true, ownedServerStopped: !server.listening };
  await writeFile(`${output}/receipt.json`, JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify(receipt));
}
