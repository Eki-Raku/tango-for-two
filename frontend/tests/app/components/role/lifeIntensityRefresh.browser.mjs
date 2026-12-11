// 真实 React + Chromium 合成回归；网络及业务时间仅在 fixture 内控制，不代替 Dot 业务验收。
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const requestId = "\0life-intensity-fixture-request";
const entryId = "\0life-intensity-fixture-entry";
const fixture = `
import React from "react";
import { createRoot } from "react-dom/client";
import { LifeIntensityPanel } from "/app/components/role/LifeIntensityPanel.tsx";
import { syncBusinessClock } from "/app/lib/business-clock.ts";
import { setStoredAuthTokens } from "/app/lib/auth-tokens.ts";
setStoredAuthTokens({accessToken:"synthetic",refreshToken:"synthetic-refresh",sessionId:"life-clock"}, "https://synthetic.invalid");
const initialNow = Date.now();
const state = (extra = {}) => ({ intensity: "basic", lineage_id: "synthetic-lineage",
  used: 2, limit: 2, local_date: "2026-10-20", reason: "daily_generation_limit",
  next_eligible_at: (initialNow + 60000) / 1000, timezone_name: "Asia/Shanghai",
  last_outcome: null, ...extra });
const requests = [];
let roleId = 42, revision = 0, saved = 0;
const ui = createRoot(document.getElementById("root"));
const render = () => ui.render(React.createElement(LifeIntensityPanel,
  { roleId, refreshRevision: revision, backendPath: "https://synthetic.invalid", onSaved: () => { saved++; } }));
window.lifeFixture = {
  request(path, options = {}) {
    return new Promise((resolve, reject) => {
      requests.push({ path, options, resolve, reject });
      if (requests.length === 1) {
        if (location.search.includes("initial-error")) reject(new Error("合成读取失败"));
        else if (!location.search.includes("initial-pending")) resolve(state());
      }
    });
  },
  reads: () => requests.filter(item => item.options.method !== "PUT").length,
  calls: () => requests.map(item => ({ path: item.path, method: item.options.method || "GET", aborted: item.options.signal.aborted })),
  resolve: (index, extra = {}) => requests[index].resolve(state(extra)),
  fail: index => requests[index].reject(new Error("合成读取失败")),
  role: next => { roleId = next; render(); },
  revision: () => { revision++; render(); },
  simulate: iso => syncBusinessClock(new Response(null, { headers: { "X-T2-Simulation-Time": String(Date.parse(iso) / 1000) } })),
  unmount: () => ui.unmount(),
  saved: () => saved,
};
render();
`;

const scenarios = [
  ["首次不结算读取十五秒后释放，手动重读恢复且旧响应不写回", async page => {
    const refresh = page.getByRole("button", { name: "刷新生活状态", exact: true });
    await page.clock.runFor(14999);
    assert.equal(await refresh.isDisabled(), true);
    await page.clock.runFor(1);
    await page.getByRole("alert").filter({ hasText: "读取超时" }).waitFor();
    assert.equal(await refresh.isDisabled(), false);
    assert.doesNotMatch(await panelText(page), /已进行/);
    await refresh.click(); await expectReads(page, 2);
    await resolve(page, 1, { next_eligible_at: null });
    await page.getByText(/今日已进行 2 次/).waitFor();
    await resolve(page, 0, { used: 99, next_eligible_at: null });
    assert.doesNotMatch(await panelText(page), /99 次/);
    assert.equal(await page.getByRole("alert").count(), 0);
    assert((await page.evaluate(() => window.lifeFixture.calls())).every(call => call.method === "GET"));
  }, "initial-pending"],
  ["刷新不结算时旧次数明确历史，下一次读取不被超时取消阻断", async page => {
    const refresh = page.getByRole("button", { name: "刷新生活状态", exact: true });
    await refresh.click(); await expectReads(page, 2);
    await page.clock.runFor(15000);
    assert.equal(await refresh.isDisabled(), false);
    assert.match(await panelText(page), /刷新失败[\s\S]*上次读取[\s\S]*2 次/);
    assert.doesNotMatch(await panelText(page), /今日已进行/);
    await refresh.click(); await expectReads(page, 3);
    await resolve(page, 2, { used: 1, reason: "ready", next_eligible_at: null });
    await page.getByText(/今日已进行 1 次/).waitFor();
    await resolve(page, 1, { used: 99, next_eligible_at: null });
    assert.doesNotMatch(await panelText(page), /99 次/);
  }],
  ["恢复时刻仅一次读取，新响应确认新日期和次数", async page => {
    await page.clock.runFor(59999);
    assert.equal(await reads(page), 1);
    await page.clock.runFor(1);
    await expectReads(page, 2);
    assert.match(await panelText(page), /正在刷新[\s\S]*上次读取[\s\S]*2 次/);
    await resolve(page, 1, { used: 0, local_date: "2026-10-21", reason: "ready", next_eligible_at: null });
    await page.getByText(/今日已进行 0 次/).waitFor();
    assert.match(await panelText(page), /2026-10-21/);
    await page.clock.runFor(600000);
    assert.equal(await reads(page), 2);
  }],
  ["恢复读取失败保留历史，焦点和可见事件合并在途读取", async page => {
    await page.clock.runFor(60000);
    await expectReads(page, 2);
    await page.evaluate(() => window.lifeFixture.fail(1));
    await page.getByRole("status").filter({ hasText: "刷新失败" }).waitFor();
    assert.match(await panelText(page), /上次读取[\s\S]*2 次/);
    await page.clock.runFor(600000);
    assert.equal(await reads(page), 2);
    await page.evaluate(() => { window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange")); });
    await expectReads(page, 3);
    await resolve(page, 2, { used: 1, reason: "ready", next_eligible_at: null });
    await page.getByText(/今日已进行 1 次/).waitFor();
    assert.equal(await page.getByRole("alert").count(), 0);
  }],
  ["相同过期恢复时刻不自旋，业务时钟变化采用后端偏移", async page => {
    await page.evaluate(() => window.lifeFixture.simulate("2026-10-20T16:02:00Z"));
    await expectReads(page, 2);
    await resolve(page, 1);
    await page.getByRole("status").filter({ hasText: "恢复时间已到" }).waitFor();
    await page.clock.runFor(600000);
    assert.equal(await reads(page), 2);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expectReads(page, 3);
    await resolve(page, 2, { used: 0, reason: "ready", next_eligible_at: null });
    await page.getByText(/今日已进行 0 次/).waitFor();
  }],
  ["较早的在途读取跨恢复时刻时仅补读一次", async page => {
    await page.clock.runFor(50000);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expectReads(page, 2);
    await page.clock.runFor(10000);
    assert.equal(await reads(page), 2);
    await resolve(page, 1);
    await expectReads(page, 3);
    await resolve(page, 2, { used: 0, reason: "generation_interval", next_eligible_at: Date.parse("2026-10-20T16:01:00Z") / 1000 });
    await page.getByText(/今日已进行 0 次/).waitFor();
    await page.clock.runFor(59999);
    assert.equal(await reads(page), 3);
    await page.clock.runFor(1);
    await expectReads(page, 4);
    await resolve(page, 3, { used: 1, reason: "ready", next_eligible_at: null });
    await page.getByText(/今日已进行 1 次/).waitFor();
    await page.clock.runFor(600000);
    assert.equal(await reads(page), 4);
  }],
  ["角色切换取消旧读，迟到结果和旧计数不进入新角色", async page => {
    await page.getByRole("button", { name: "刷新生活状态" }).click();
    await expectReads(page, 2);
    await page.evaluate(() => window.lifeFixture.role(7));
    await expectReads(page, 3);
    assert.equal(await page.evaluate(() => window.lifeFixture.calls()[1].aborted), true);
    assert.doesNotMatch(await panelText(page), /已进行 2 次/);
    await resolve(page, 2, { used: 1, reason: "ready", next_eligible_at: null });
    await page.getByText(/今日已进行 1 次/).waitFor();
    await resolve(page, 1, { used: 99 });
    assert.doesNotMatch(await panelText(page), /99 次/);
    await page.getByRole("button", { name: "刷新生活状态" }).click();
    await expectReads(page, 4);
    await page.evaluate(() => window.lifeFixture.unmount());
    assert.equal(await page.evaluate(() => window.lifeFixture.calls()[3].aborted), true);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.clock.runFor(600000);
    assert.equal(await reads(page), 4);
  }],
  ["键盘保存期间保留焦点并阻止重复选择，成功后继续切档", async page => {
    const radios = page.getByRole("radio");
    await radios.nth(0).focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await radios.nth(1).isChecked(), true);
    assert.equal(await radios.nth(1).evaluate(el => el === document.activeElement), true);
    await page.keyboard.press("ArrowRight");
    await radios.nth(2).dispatchEvent("click");
    assert.equal((await page.evaluate(() => window.lifeFixture.calls())).length, 2);
    assert.equal(await radios.nth(1).isChecked(), true);
    assert.equal(await radios.nth(1).evaluate(el => el === document.activeElement), true);
    await resolve(page, 1, { intensity: "standard", limit: 8, reason: "ready", next_eligible_at: null });
    assert.equal(await radios.nth(1).evaluate(el => el === document.activeElement), true);
    await page.keyboard.press("ArrowRight");
    assert.equal(await radios.nth(2).isChecked(), true);
    assert.equal((await page.evaluate(() => window.lifeFixture.calls())).length, 3);
    await page.evaluate(() => window.lifeFixture.fail(2));
    await page.getByRole("alert").waitFor();
    assert.equal(await radios.nth(1).isChecked(), true);
    assert.equal(await radios.nth(2).evaluate(el => el === document.activeElement), true);
  }],
  ["档位立即显示待确认选择，保存失败恢复服务端值", async page => {
    const radios = page.getByRole("radio");
    await radios.nth(1).click();
    assert.equal(await radios.nth(1).isChecked(), true);
    assert.equal(await radios.nth(0).isChecked(), false);
    assert.equal(await radios.nth(1).getAttribute("aria-disabled"), "true");
    await page.getByRole("status").filter({ hasText: "正在保存" }).waitFor();
    await page.evaluate(() => window.lifeFixture.fail(1));
    await page.getByRole("alert").waitFor();
    assert.equal(await radios.nth(0).isChecked(), true);
    assert.equal(await radios.nth(1).isChecked(), false);
    assert.equal(await radios.nth(0).isDisabled(), false);
    assert.equal(await page.evaluate(() => window.lifeFixture.saved()), 0);
    await radios.nth(0).click();
    assert.equal((await page.evaluate(() => window.lifeFixture.calls())).length, 2);
  }],
  ["保存期间的恢复事件不取消保存，完成后只重读一次", async page => {
    await page.getByRole("radio").nth(1).click();
    assert.equal(await page.evaluate(() => window.lifeFixture.calls()[1].method), "PUT");
    await page.evaluate(() => { window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange")); });
    await page.clock.runFor(20000);
    assert.equal(await reads(page), 1);
    assert.equal(await page.evaluate(() => window.lifeFixture.calls()[1].aborted), false);
    await resolve(page, 1, { intensity: "standard", limit: 8, reason: "ready", next_eligible_at: null });
    await expectReads(page, 2);
    await resolve(page, 2, { intensity: "standard", limit: 8, used: 3, reason: "ready", next_eligible_at: null });
    await page.getByText(/今日已进行 3 次/).waitFor();
    assert.equal(await page.evaluate(() => window.lifeFixture.saved()), 1);
  }],
  ["首次读取失败不显示虚构计数，前台恢复可正常确认", async page => {
    await page.getByRole("status").filter({ hasText: "暂时无法读取" }).waitFor();
    assert.doesNotMatch(await panelText(page), /已进行/);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expectReads(page, 2);
    await resolve(page, 1, { used: 0, reason: "ready", next_eligible_at: null });
    await page.getByText(/今日已进行 0 次/).waitFor();
  }, "initial-error"],
];
const reads = page => page.evaluate(() => window.lifeFixture.reads());
const expectReads = (page, count) => page.waitForFunction(count => window.lifeFixture.reads() === count, count, { timeout: 2000 });
const panelText = page => page.getByRole("region", { name: "生活强度", exact: true }).innerText();
const resolve = (page, index, extra = {}) => page.evaluate(({ index, extra }) => window.lifeFixture.resolve(index, extra), { index, extra });

test("生活强度在恢复时刻和返回前台确认状态，保留真实读取边界", { timeout: 60000 }, async context => {
  const server = await createServer({
    configFile: false, envDir: false, root, logLevel: "silent", cacheDir: "node_modules/.vite/life-intensity-refresh",
    resolve: { dedupe: ["react", "react-dom"], alias: [
      { find: "~/lib/api/core", replacement: "virtual:life-intensity-request" },
      { find: "~", replacement: `${root}/app` },
    ] },
    server: { host: "127.0.0.1", port: 0 },
    plugins: [{ name: "life-intensity-fixture", resolveId(id) {
      if (id === "virtual:life-intensity-request") return requestId;
      if (id === "/life-intensity-fixture-entry.js") return entryId;
    }, load(id) {
      if (id === requestId) return "export const request = (...args) => window.lifeFixture.request(...args);";
      if (id === entryId) return fixture;
    }, configureServer(vite) {
      vite.middlewares.use("/life-intensity-fixture", (_request, response) => {
        response.setHeader("Content-Type", "text/html");
        response.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>生活强度合成回归</title><div id="root"></div><script type="module" src="/life-intensity-fixture-entry.js"></script></html>');
      });
    } }],
  });
  let browser;
  try {
    await server.listen();
    const origin = server.resolvedUrls.local[0];
    browser = await chromium.launch({ headless: true });
    for (const [name, scenario, query = ""] of scenarios) await context.test(name, async () => {
      const page = await browser.newPage({ timezoneId: "America/New_York" });
      const failures = [];
      page.on("pageerror", error => failures.push(error.message));
      await page.route("**/*", route => new URL(route.request().url()).origin === new URL(origin).origin
        ? route.continue() : route.abort());
      try {
        const time = new Date("2026-10-20T15:59:00Z");
        await page.clock.install({ time: new Date(time.getTime() - 60_000) });
        await page.clock.pauseAt(time);
        await page.goto(`${origin}life-intensity-fixture?${query}`);
        await expectReads(page, 1);
        if (!query) await page.getByText(/今日已进行 2 次/).waitFor();
        assert.equal(await page.locator("vite-error-overlay").count(), 0);
        await scenario(page);
        assert.deepEqual(failures, []);
      } finally { await page.close(); }
    });
  } finally { await browser?.close(); await server.close(); }
});
