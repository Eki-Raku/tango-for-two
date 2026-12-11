import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { pickOpenPort, startPreview, stopVite, waitForPreviewBuild } from "./runtime-behavior-harness.mjs";
import { startSQLiteHost } from "./sqlite-test-host.mjs";

const account = "isolated-e2e-player";
const message = "请记住今天整理了图书馆书架";
const reply = "已记下今天整理了图书馆书架。";
const output = fileURLToPath(new URL("../output/playwright/sqlite-page/", import.meta.url));
await mkdir(output, { recursive: true });
const dataDirectory = await mkdtemp(join(tmpdir(), "t2-compiled-sqlite-"));
const port = await pickOpenPort();
const origin = `http://127.0.0.1:${port}`;
const preview = startPreview(port, process.env.T2_ROUTE_BUILD_DIR || "build-game-app/client");
const databasePaths = new Set([
  "/api/system/config", "/api/role/list", "/api/role/detail", "/api/chat/unread-summary", "/api/chat/history",
  "/api/role/delete", "/api/chat/send", "/api/chat/stop", "/api/chat/active-reply", "/api/chat/read-cursor", "/api/events/stream",
]);
const reqs = [];
const errors = [];
const elapsedMs = {};
let started = 0;
function beginStep() { started = performance.now(); }
function endStep(name) { elapsedMs[name] = performance.now() - started; }
const unexpectedOrigins = [];
/** @type {import("playwright").Browser} */
let browser;
/** @type {Awaited<ReturnType<typeof startSQLiteHost>>} */
let host;
/** @type {import("playwright").Page} */
let page;
/** @type {{ user_message_id: number } | undefined} */
let rejectedAcknowledgement;

async function api(current, path, payload, method = payload ? "POST" : "GET") {
  const response = await fetch(current.backend + "/api" + path, {
    method, headers: { Origin: origin, Authorization: `Bearer ${current.token}`, "Content-Type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const result = await response.json();
  assert.equal(response.status, 200, `${path}: ${result.code}`);
  assert.equal(result.code, 200);
  return result.data;
}

async function openPage(current, width = 390, path = "/chat") {
  const context = await browser.newContext({ viewport: { width, height: 844 }, reducedMotion: "reduce" });
  await context.addInitScript(({ backend, token, refreshToken }) => {
    localStorage.setItem("t2_auth_session_v2", JSON.stringify({
      version: 2, backendScope: backend, tokenVersion: 1, accessToken: token, refreshToken, sessionId: "sqlite-fixture-session",
    }));
  }, { backend: current.backend, token: current.token, refreshToken: process.env.T2_ROUTE_LEGACY_SESSION === "1" ? "isolated-route-refresh" : undefined });
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && url.pathname === "/t2-config.json") return route.fulfill({ json: { backendPath: current.backend } });
    if (url.origin === origin || ["data:", "blob:"].includes(url.protocol)) return route.continue();
    if (url.origin !== current.backend) {
      unexpectedOrigins.push(url.origin);
      return route.abort();
    }
    if (databasePaths.has(url.pathname)) {
      reqs.push({ path: url.pathname, method: route.request().method() });
      if (url.pathname === "/api/chat/send" && !rejectedAcknowledgement) {
        const saved = await route.fetch();
        assert.equal(saved.status(), 200);
        rejectedAcknowledgement = (await saved.json()).data;
        assert.ok(rejectedAcknowledgement.user_message_id);
        return route.abort("connectionreset");
      }
      return route.continue();
    }
    const accountServices = {
      "/api/auth/profile": { user_id: account, user_name: "隔离账号", role: "user", is_active: true,
        account_status: "active", user_timezone: "Asia/Shanghai", display_timezone: "Asia/Shanghai" },
      "/api/access/me": { permissions: ["chat.view", "chat.send", "roles.view", "roles.manage", "roles.edit.view", "settings.view"], menus: [] },
      "/api/features/availability": { schema_version: 1, features: {} },
      "/api/notifications/privacy": { push_preview_level: "off" },
      "/api/proactive/preferences": { enabled: false },
      "/api/proactive/status": { kind: "idle", status: "idle" },
      "/api/role/avatar/generate/status": [],
    };
    return route.fulfill({ json: { code: 200, msg: "隔离账号服务", data: accountServices[url.pathname] ?? {} } });
  });
  const opened = await context.newPage();
  opened.setDefaultTimeout(12_000);
  opened.on("pageerror", error => errors.push(error.message));
  await opened.goto(`${origin}${path}`, { waitUntil: "domcontentloaded" });
  return opened;
}

async function checkUnknownRoutes() {
  const paths = ["/missing-page", "/unknown/route", "/roles/missing/extra", "/没有这个页面/分支"];
  for (const width of [390, 1180]) {
    for (const path of paths) {
      for (const suffix of ["", "?view=detail#entry"]) {
        const url = new URL(path + suffix, origin);
        page = await openPage(host, width, url.pathname + url.search + url.hash);
        const alert = page.getByRole("alert").filter({ hasText: "找不到这个页面" });
        const home = alert.getByRole("link", { name: "回到首页" });
        await home.waitFor({ timeout: 4000 });
        await home.click();
        const input = page.getByRole("textbox", { name: "聊天输入" });
        const enter = page.getByRole("button", { name: "进入", exact: true });
        await input.or(enter).first().waitFor();
        // 早期版本的首页有单独的进入按钮。先验证往返，再从该版实际入口读取历史。
        if (await input.isVisible()) await page.getByText(message, { exact: true }).waitFor();
        await page.goBack();
        await alert.waitFor();
        assert.equal(page.url(), url.href);
        await page.goForward();
        await input.or(enter).first().waitFor();
        if (await enter.isVisible()) await enter.click();
        await input.waitFor();
        assert.equal(new URL(page.url()).pathname, "/chat");
        await page.getByText(message, { exact: true }).waitFor();
        await page.getByText(reply, { exact: true }).waitFor();
        await page.context().close();
      }
    }
  }
}

async function run() {
  await waitForPreviewBuild(origin, preview);
  host = await startSQLiteHost(origin, { replies: true, dataDirectory });
  const role = await api(host, "/role/save", { role_name: "隔离端内角色", source_work: "端内实页验证", interaction_mode: "remote" });
  await api(host, "/system/config", { role_id: role.role_id }, "PUT");
  browser = await chromium.launch({ headless: true });
  if (process.argv.includes("--unknown-routes")) {
    await api(host, "/chat/send", { role_id: role.role_id, client_operation_id: "route-check", user_input: message });
    await checkUnknownRoutes();
    assert.deepEqual(unexpectedOrigins, []);
    assert.deepEqual(errors, []);
    console.log("两个视口的 16 组未知地址均可往返，并从聊天页重新读到 SQLite 中的原对话。");
    return;
  }
  beginStep();
  page = await openPage(host);
  await page.getByRole("textbox", { name: "聊天输入" }).waitFor();
  endStep("openChat");
  beginStep();
  await page.getByRole("textbox", { name: "聊天输入" }).fill(message);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page.locator('[data-message-source="humanized_reply"]').getByText(reply, { exact: true }).waitFor();
  endStep("sendAndReceiveAfterLostAck");
  await page.screenshot({ path: `${output}received.png`, animations: "disabled" });
  const received = await api(host, "/chat/history", { role_id: role.role_id, limit: 20 });
  assert.deepEqual(received.map(row => row.message), [message, reply]);
  assert.ok(rejectedAcknowledgement, "需要收到持久化后被丢弃的发送回执");
  assert.equal(received[0].id, rejectedAcknowledgement.user_message_id);
  assert.equal(reqs.filter(req => req.path === "/api/chat/send" && req.method === "POST").length, 1);
  assert.ok(reqs.some(req => req.path === "/api/events/stream"));

  await page.context().close();
  await host.stop();
  beginStep();
  host = await startSQLiteHost(origin, { replies: true, dataDirectory });
  page = await openPage(host);
  await page.getByText(message, { exact: true }).waitFor();
  await page.getByText(reply, { exact: true }).waitFor();
  assert.equal(await page.locator("[data-message-id]").count(), 2);
  endStep("restartAndRestoreConversation");
  const persisted = await api(host, "/chat/history", { role_id: role.role_id, limit: 20 });
  assert.deepEqual(persisted.map(row => [row.id, row.message]), received.map(row => [row.id, row.message]));
  assert.equal(reqs.filter(req => req.path === "/api/chat/send" && req.method === "POST").length, 1);
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpectedOrigins, []);
  await page.screenshot({ path: `${output}after-restart.png`, animations: "disabled" });
  await page.context().close();
  await checkUnknownRoutes();
  await host.stop();
  host = await startSQLiteHost(origin, { browserDev: true, dataDirectory });
  for (const width of [390, 1180]) {
    const name = `删除验证角色 ${width}`;
    await api(host, "/role/save", { role_name: name, source_work: "隔离角色永久删除", interaction_mode: "remote" });
    beginStep();
    page = await openPage(host, width, "/roles");
    const card = page.getByRole("button", { name: new RegExp(`^查看${name}的角色操作`) });
    await card.click();
    const remove = page.getByRole("button", { name: `删除角色：${name}`, exact: true });
    await remove.waitFor();
    endStep(`openRoleActions${width}`);
    const size = await remove.boundingBox();
    const footer = await remove.locator("..").boundingBox();
    assert.ok(size && footer && Math.abs(size.width-footer.width)<1, "长按钮占满操作区");
    const dialog = page.getByRole("dialog", {name:"删除角色"});
    const confirm = dialog.getByRole("button", {name:"确认删除"});
    const before = reqs.filter(item=>item.path==="/api/role/delete").length;
    await remove.click();
    await dialog.getByText(name,{exact:false}).waitFor();
    assert.ok(await confirm.isDisabled());
    await page.keyboard.press("Enter");
    assert.equal(reqs.filter(item=>item.path==="/api/role/delete").length,before);
    if (await dialog.isVisible()) await dialog.getByRole("button", {name:"取消",exact:true}).click();
    beginStep();
    await remove.click();
    await dialog.getByRole("button", {name: "确认删除 (10s)", exact: true}).waitFor();
    assert.ok(await confirm.isDisabled());
    await page.screenshot({path:`${output}deletion-${width}.png`, animations:"disabled"});
    await dialog.getByRole("button", {name: "确认删除", exact: true, disabled: false}).waitFor();
    assert.equal(reqs.filter(item=>item.path==="/api/role/delete").length,before);
    const response = page.waitForResponse(response => new URL(response.url()).pathname === "/api/role/delete");
    await confirm.click();
    assert.equal((await response).status(), 200);
    await dialog.waitFor({state:"hidden"});
    await card.waitFor({state:"detached"});
    endStep(`confirmDeletionAndUpdateRoster${width}`);
    assert.equal(reqs.filter(item=>item.path==="/api/role/delete").length,before+1);
    assert.equal((await api(host,"/role/list")).some(row=>row.role_name===name),false);
    await page.context().close();
  }
  // Keep this persistence regression outside the frozen timed journey.
  for (const width of [390, 1180]) {
    page = await openPage(host, width, "/settings?tab=appearance");
    const names = ["触觉震动反馈", "交互音效", "展开错误详情"];
    const original = new Map();
    for (const name of names) {
      const toggle = page.getByRole("switch", { name, exact: true });
      await toggle.waitFor();
      const widthAndHeight = await toggle.evaluate(node => {
        if (!(node instanceof HTMLElement)) throw new Error("设置开关应为可点击的 HTML 元素");
        return [node.offsetWidth, node.offsetHeight];
      });
      assert.deepEqual(widthAndHeight, [36, 20]);
      original.set(name, await toggle.isChecked());
      await toggle.click();
      assert.notEqual(await toggle.isChecked(), original.get(name));
    }
    await page.reload({ waitUntil: "domcontentloaded" });
    for (const name of names) {
      const toggle = page.getByRole("switch", { name, exact: true });
      await toggle.waitFor();
      assert.notEqual(await toggle.isChecked(), original.get(name));
      await toggle.focus();
      await page.keyboard.press("Space");
      assert.equal(await toggle.isChecked(), original.get(name));
    }
    await page.context().close();
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpectedOrigins, []);
  await writeFile(`${output}result.json`, JSON.stringify({ elapsedMs, passed: true, width: 390, realSqliteRows: 2, hostRestart: true, sends: 1, acknowledgementDropped: true, roleDeletionViewports: [390,1180] }, null, 2));
  console.log("构建后的聊天页通过实测。发送已写入 SQLite，回执丢失时仍从实时流收到回复，宿主重启后两条历史原样恢复。");
}

try {
  await run();
} catch (error) {
  if (page && !page.isClosed() && process.argv.includes("--unknown-routes")) {
    console.error("未能从隔离页面返回聊天", new URL(page.url()).pathname, await page.getByRole("link").allTextContents());
  }
  if (page && !page.isClosed()) await page.screenshot({ path: `${output}failure.png`, timeout: 3000 }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await host?.stop();
  await stopVite(preview);
  await rm(dataDirectory, { recursive: true, force: true });
}
