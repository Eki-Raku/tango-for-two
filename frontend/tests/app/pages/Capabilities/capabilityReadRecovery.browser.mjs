// 实际 React 页面组件，合成账号/路由/请求；不代表正常 SPA 或真实后端验收。
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const fixture = `
import React from "react";
import { createRoot } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import Capabilities from "/app/pages/Capabilities/Capabilities.tsx";
import { useAuthStore, useChatStore, useConfigStore, useRoleStore } from "virtual:capability-stores";
const calls = [];
let projects = [];
let recallOutcome = null;
let sharingEnabled = false;
let holdCost=false;
const costCalls=[];
const costData=(amount="20")=>({cycle:{grant:"1000"},saved:{},nodes:Object.fromEntries(["life","interest","sharing","recall"].map(key=>[key,{state:"enabled",source:"baseline",sample_count:0,credits:{low:amount,high:amount},tokens:{low:"100",high:"200"},cycle_percent:{low:"1",high:"2"},unit:key==="life"?"day":"trigger",missing:[]} ])),basis:"合成基准",notes:[]});
const ui = createRoot(document.getElementById("root"));
const router = createMemoryRouter([{ path: "/capabilities/:id", Component: Capabilities }], { initialEntries: ["/capabilities/42"] });
const cycle={id:"synthetic-cycle",starts_at:"2026-10-20T00:00:00Z",ends_at:"2026-11-19T00:00:00Z",grant:"100",settled:"0",available:"100"};
const totals=(used=2)=>({credits:"0",pending_reconcile_calls:0,calls:used,measured_tokens:0,unknown_calls:used,byok_calls:0,byok_tokens:0});
const response = (path, used = 2) => path.includes("life-intensity")
  ? { intensity: "basic", lineage_id: "synthetic-lineage", used, limit: 2, local_date: "2026-10-20", reason: "daily_generation_limit", next_eligible_at: null, last_outcome: null }
  : path.includes("personal-usage") ? {cycle,usage:totals(used),items:[],group:{name:"合成组"}}
  : path.includes("capability-tree") ? {cycle,nodes:[],unattributed_calls:0,total:totals(used)}
  : path.includes("deep-recall") ? {enabled:true,lineage_id:"synthetic-lineage",revision:"synthetic-revision",cycle,usage:totals(used),last_outcome:recallOutcome}
  : path.includes("interest-project") ? {enabled:false,lineage_id:"synthetic-lineage",projects,life:{reason:"waiting",last_outcome:null},interest_usage:{...totals(2),cycle}}
  : { enabled: sharingEnabled, effective: false, lineage_id: "synthetic-lineage", frequency: "standard" };
window.capabilityFixture = {
  recallOutcome: state => { recallOutcome=state ? {state,at:1792508400} : null; },
  projects: value => { projects = value; },
  holdCost:()=>{holdCost=true;},
  costCalls:()=>costCalls.length,
  finishCost:(i,amount)=>costCalls[i].resolve(costData(amount)),
  failCost:i=>costCalls[i].reject(new Error("合成估算读取失败")),
  request(path, options = {}) { if (path.includes("life-snapshot")) return Promise.resolve({role_id:Number(path.split("/")[2]),role_local_time:"2026-10-20T16:00:00+08:00",current_activity:null,life_activity:null}); if (path.includes("cost-estimate")) { if (!holdCost) return Promise.resolve(costData()); return new Promise((resolve,reject)=>costCalls.push({resolve,reject})); } return new Promise((resolve, reject) => calls.push({ path, options, resolve, reject })); },
  calls: () => calls.map(item => ({ path: item.path, method: item.options.method || "GET", aborted: item.options.signal.aborted })),
  settleLast: (fail = false) => {
    const item = calls.at(-1);
    if (fail) { item.reject(new Error("合成保存失败")); return; }
    const enabled = item.options.body.enabled;
    if (item.path === "/proactive/sharing-capability") sharingEnabled = enabled;
    item.resolve({ ...response(item.path), enabled });
  },
  staleLast: () => { const error = new Error("记录已变化，请刷新后重试"); error.name = "ApiError"; error.errorCode = "COMMON-9009"; error.userMessage = error.message; calls.at(-1).reject(error); },
  rejectOne: index => calls[index].reject(new Error("合成网络失败")),
  rejectFrom: index => calls.slice(index).forEach(item => item.reject(new Error("合成网络失败"))),
  resolveFrom: (index, used = 2) => calls.slice(index).forEach(item => item.resolve(response(item.path, used))),
  scope: kind => {
    if (kind === "archived") useRoleStore.setState({ roles: [{ role_id: 42, role_name: "合成角色42", archived_at: "2026-10-20" }] });
    if (kind === "role") return router.navigate("/capabilities/7" + router.state.location.search);
    if (kind === "account") useAuthStore.setState({ user: { user_id: "synthetic-other" } });
    if (kind === "session") useAuthStore.setState({ sessionId: "synthetic-next-session" });
    if (kind === "backend") useConfigStore.setState({ backendPath: "https://other.synthetic.invalid" });
    if (kind === "world") useChatStore.setState({ conversationScopeByRoleId: { 42: { chapterId: "synthetic-next-chapter", lineageId: "synthetic-next-lineage" } } });
  },
  unmount: () => ui.unmount(),
};
ui.render(React.createElement(RouterProvider, { router }));
`;
const virtual = {
  "capability-access": "export const useAccess = () => ({ can: () => true, canVisit: () => true });",
  "capability-entry": fixture,
  "capability-character": `export const characterApi={lifeSnapshot:(roleId,backendPath,options)=>window.capabilityFixture.request("/character/"+roleId+"/life-snapshot",options)};`,
  "capability-request": "export const request = (...args) => window.capabilityFixture.request(...args);",
  "capability-stores": `import {create} from "zustand";
    import {createAccountSessionKey} from "/app/lib/account-scope.ts";
    const roster = [{role_id:42,role_name:"合成角色42"},{role_id:7,role_name:"合成角色7"}];
    export const useAuthStore=create(()=>({user:{user_id:"synthetic-account"},sessionId:"synthetic-session",accessToken:"",refreshToken:""}));
    export const useConfigStore=create(()=>({remoteReady:true,roleId:42,backendPath:"https://synthetic.invalid"}));
    export const useChatStore=create(()=>({conversationScopeByRoleId:{42:{chapterId:"synthetic-chapter",lineageId:"synthetic-lineage"}}}));
    export function currentRosterScope(backendPath, accountId) {
      return createAccountSessionKey({backendPath,accountId,sessionId:useAuthStore.getState().sessionId});
    }
    export const useRoleStore=create((set,get)=>({roles:[],verifiedRosterScope:"",loadRoles:async()=>{
      const scope = currentRosterScope(useConfigStore.getState().backendPath, useAuthStore.getState().user?.user_id);
      if (scope && get().verifiedRosterScope !== scope) set({roles:roster,verifiedRosterScope:scope});
    }}));
    export const selectRoles=s=>s.roles;export const selectAuthUser=s=>s.user;`,
  "capability-config": `import {useConfigStore} from "virtual:capability-stores";export const useAppConfig=()=>useConfigStore(s=>s);`,
  "capability-account": `export * from "/app/lib/account-scope.ts";
    export {currentRosterScope as currentAccountScopeKey} from "virtual:capability-stores";
    export const selectCurrentAuthSessionId=state=>state.sessionId;`,
  "capability-role-controller": `import {useRoleStore} from "virtual:capability-stores";
    import {useAppConfig} from "virtual:capability-config";
    export const useRoleEditPageController=routeRoleId=>{
      const runtime=useAppConfig();
      const currentRole=useRoleStore(s=>s.roles.find(r=>r.role_id===routeRoleId));
      return {runtime,routeRoleId,currentRole,roleAvatarUrl:"",dismissOperationToast:()=>{},setRelationshipReloadGeneration:()=>{}};
    };`,
};
const calls = page => page.evaluate(() => window.capabilityFixture.calls());
const expectCalls = (page, count) => page.waitForFunction(count => window.capabilityFixture?.calls().length === count, count, { timeout: 5000 });
const resolveFrom = (page, index, used = 2) => page.evaluate(({ index, used }) => window.capabilityFixture.resolveFrom(index, used), { index, used });

test("能力概览与生活读取有界释放，下一读保留正常归属与真实结果", { timeout: 60000 }, async context => {
  const cacheDir = await mkdtemp(join(tmpdir(), "t2-capability-recovery-"));
  context.after(() => rm(cacheDir, { recursive: true, force: true }));
  const server = await createServer({ configFile: false, envDir: false, root, cacheDir, logLevel: "silent",
    optimizeDeps: { noDiscovery: true, include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime", "react-router", "zustand", "lucide-react", "radix-ui", "@radix-ui/react-slot", "framer-motion", "class-variance-authority", "clsx", "tailwind-merge"] },
    resolve: { dedupe: ["react", "react-dom", "zustand"], alias: [
      { find: /^.*\/AccessProvider(?:\.tsx)?$/, replacement: "virtual:capability-access" },
      { find: "~/lib/api/character", replacement: "virtual:capability-character" },
      { find: "~/lib/api/core", replacement: "virtual:capability-request" },
      { find: /^(?:~\/hooks\/|\.\/)useAppConfig(?:\.ts)?$/, replacement: "virtual:capability-config" },
      { find: "~/lib/account-scope", replacement: "virtual:capability-account" },
      { find: /^~\/stores(?:\/(?:authStore|chatStore|roleStore))?$/, replacement: "virtual:capability-stores" },
      { find: /^\.\.\/RoleEdit\/RoleEdit$/, replacement: "virtual:capability-role-controller" },
      { find: "~", replacement: `${root}/app` },
    ] },
    server: { host: "127.0.0.1", port: 0 },
    plugins: [{ name: "capability-read-fixture", resolveId(id) {
      if (id.startsWith("virtual:")) return "\0" + id.slice(8);
      if (id === "/capability-read-entry.js") return "\0capability-entry";
    }, load(id) { if (id.startsWith("\0")) return virtual[id.slice(1)]; }, configureServer(vite) {
      vite.middlewares.use("/t2-config.json", (_request, response) => { response.setHeader("Content-Type", "application/json"); response.end('{"backendPath":"https://synthetic.invalid","roleId":42}'); });
      vite.middlewares.use("/capability-read-fixture", (_request, response) => {
        response.setHeader("Content-Type", "text/html");
        response.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>能力读取合成回归</title><div id="root"></div><script type="module" src="/capability-read-entry.js"></script></html>');
      });
    } }],
  });
  let browser;
  const run = async (name, scenario, writes = false) => context.test(name, async () => {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (["warning", "error"].includes(message.type())) errors.push(message.text()); });
    const origin = server.resolvedUrls.local[0];
    await page.route("**/*", route => new URL(route.request().url()).origin === new URL(origin).origin ? route.continue() : route.abort());
    try {
      const time = new Date("2026-10-20T15:59:00Z");
      await page.clock.install({ time }); await page.clock.pauseAt(time);
      await page.goto(`${origin}capability-read-fixture`);
      await expectCalls(page, 5);
      await scenario(page);
      if (!writes) assert((await calls(page)).every(call => call.method === "GET"));
      assert.deepEqual(errors, []);
    } catch (error) { throw new Error(`${String(error)}; pageerrors=${JSON.stringify(errors)}`, { cause: error }); }
    finally { await page.close(); }
  });
  try {
    await server.listen(); browser = await chromium.launch({ headless: true });
    await run("消耗参考失败重试不改配置，快速节点切换隔离迟到结果", async page => {
      await resolveFrom(page, 0);
      await page.waitForFunction(() => document.querySelector(".capability-cost-result")?.textContent.includes("20–20 credits / 日"));
      await page.evaluate(()=>window.capabilityFixture.holdCost());
      await page.getByRole("button",{name:"持续兴趣，未开启",exact:true}).click();
      await expectCalls(page,6); await resolveFrom(page,5);
      await page.waitForFunction(()=>window.capabilityFixture.costCalls()===1);
      await page.evaluate(()=>window.capabilityFixture.failCost(0));
      await page.getByText("暂时无法估算",{exact:true}).waitFor();
      await page.getByRole("button",{name:"重试",exact:true}).click();
      await page.waitForFunction(()=>window.capabilityFixture.costCalls()===2);
      await page.getByRole("button",{name:"日常生活，始终开启",exact:true}).click();
      await page.waitForFunction(()=>window.capabilityFixture.costCalls()===3);
      await page.evaluate(()=>{window.capabilityFixture.finishCost(2,"80");window.capabilityFixture.finishCost(1,"999");});
      await page.waitForFunction(() => document.querySelector(".capability-cost-result")?.textContent.includes("80–80 credits / 日"));
      assert.doesNotMatch(await page.locator(".capability-cost").innerText(), /999/);
      assert((await calls(page)).every(call=>call.method==="GET"));
    });
    await run("生活档位估算失败结束加载，重试恢复独立读取状态", async page => {
      await resolveFrom(page, 0);
      await page.evaluate(() => window.capabilityFixture.holdCost());
      await page.getByRole("button", { name: "刷新当前角色工作区", exact: true }).click();
      await expectCalls(page, 10); await resolveFrom(page, 5);
      await page.waitForFunction(() => window.capabilityFixture.costCalls() === 1);
      await page.evaluate(() => window.capabilityFixture.failCost(0));
      await page.locator(".life-intensity-estimate").filter({ hasText: "暂无法估算" }).first().waitFor();
      assert.equal(await page.locator(".life-intensity-estimate").filter({ hasText: "暂无法估算" }).count(), 3);
      assert.doesNotMatch(await page.locator(".life-intensity-options").innerText(), /正在读取估算/);
      await page.getByRole("button", { name: "重试", exact: true }).click();
      await page.waitForFunction(() => window.capabilityFixture.costCalls() === 2);
      await page.locator(".life-intensity-estimate").filter({ hasText: "正在读取估算" }).first().waitFor();
      assert.equal(await page.locator(".life-intensity-estimate").filter({ hasText: "正在读取估算" }).count(), 3);
      await page.evaluate(() => window.capabilityFixture.finishCost(1, "80"));
      await page.waitForFunction(() => document.querySelector(".capability-cost-result")?.textContent.includes("80–80 credits / 日"));
      await page.locator(".life-intensity-estimate").filter({ hasText: "正在读取估算" }).first().waitFor({ state: "detached" });
      assert.doesNotMatch(await page.locator(".life-intensity-options").innerText(), /正在读取估算/);
    });
    await run("初读不结算不冒充OFF，期限后一次重新读取恢复基础与真实状态", async page => {
      const overviewMeter = page.getByRole("meter", { name: "当前角色30天周期额度占比", exact: true });
      assert.equal(await overviewMeter.count(), 0, "没有额度回执时不呈现 0% 用量");
      await page.clock.runFor(14999);
      assert.equal(await page.getByRole("alert").count(), 0);
      await page.clock.runFor(1);
      await page.getByRole("button", {name: "持续兴趣，读取失败", exact: true}).waitFor();
      assert.equal(await overviewMeter.count(), 0, "初读失败时不呈现 0% 用量");
      assert((await calls(page)).every(call => call.aborted));
      assert.doesNotMatch(await page.getByRole("navigation", { name: "能力概览", exact: true }).innerText(), /未开启/);
      assert.equal(await page.getByRole("button", { name: "刷新当前角色工作区", exact: true }).isDisabled(), false);
      await page.getByRole("button", { name: "刷新当前角色工作区", exact: true }).click(); await expectCalls(page, 10);
      await resolveFrom(page, 5);
      await page.getByText(/今日已进行 2 次/).waitFor();
      await overviewMeter.waitFor();
      assert.equal(await overviewMeter.getAttribute("aria-valuenow"), "0", "真实的零额度消耗仍然可读");
      assert.equal(await page.getByRole("radio").nth(0).isChecked(), true);
      await page.getByRole("button", { name: "持续兴趣，未开启", exact: true }).waitFor();
      assert.equal(await page.getByRole("alert").count(), 0);
      await resolveFrom(page, 0, 99);
      assert.doesNotMatch(await page.locator("#root").innerText(), /99 次/);
    });
    await run("用量故障独立重试，切页不重读其他能力且开关可用", async page => {
      const initial = await calls(page);
      const usageIndex = initial.findIndex(call => call.path.includes("capability-tree"));
      await page.evaluate(index => window.capabilityFixture.rejectOne(index), usageIndex);
      await resolveFrom(page, 0);
      const toggle = page.getByRole("switch", {name:"持续兴趣开关", exact:true});
      await page.locator('[aria-label="持续兴趣开关"]:enabled').waitFor();
      assert.equal(await toggle.isDisabled(), false);
      await page.getByRole("tab", { name: "用量", exact: true }).click();
      await page.getByText("合成网络失败", {exact:true}).waitFor();
      assert.equal((await calls(page)).length, 5);
      await page.getByRole("button", { name: "重新读取用量", exact: true }).click();
      await expectCalls(page, 6);
      assert.match((await calls(page))[5].path, /capability-tree/);
      await resolveFrom(page, 5);
      await page.getByRole("button", {name:"角色用量明细", exact:true}).click();
    });
    await run("手机点选能力进入对应配置，返回概览保留选中与焦点", async page => {
      await page.setViewportSize({ width: 390, height: 844 });
      await resolveFrom(page, 0);
      const memory = page.getByRole("button", { name: "记忆，始终开启", exact: true });
      assert.equal(await page.getByRole("region", { name: "日常生活详情" }).isVisible(), false);
      await memory.click();
      await page.getByRole("region", { name: "记忆详情" }).waitFor();
      assert.equal(await page.getByRole("navigation", { name: "能力概览", exact: true }).isVisible(), false);
      await page.locator(".capability-mobile-back").click();
      await memory.waitFor();
      assert.equal(await memory.getAttribute("aria-pressed"), "true");
      assert.equal(await memory.evaluate(element => element === document.activeElement), true);
      assert.equal(await page.getByRole("region", { name: "记忆详情" }).isVisible(), false);
    });
    await run("分享保存与刷新保留节奏行，错误通知不进入内容区域", async page => {
      await resolveFrom(page, 0);
      await page.getByRole("button", { name: "分享近况，未开启", exact: true }).click();
      await expectCalls(page, 6); await resolveFrom(page, 5);
      const toggle = page.getByRole("switch", { name: "分享近况", exact: true });
      await toggle.waitFor();
      await page.getByText("联系节奏：自然").waitFor();
      await toggle.click(); await expectCalls(page, 7);
      assert.equal(await toggle.isDisabled(), true);
      await page.evaluate(() => window.capabilityFixture.settleLast());
      await toggle.and(page.locator('[aria-checked="true"]')).waitFor();
      await page.getByRole("button", { name: "刷新当前角色工作区", exact: true }).click();
      await expectCalls(page, 12);
      assert.equal(await toggle.getAttribute("aria-checked"), "true");
      assert.equal(await page.getByText("联系节奏：自然").count(), 1);
      assert.equal(await page.locator(".capabilities-content .t2-toast").count(), 0);
      await resolveFrom(page, 7);
      await toggle.and(page.locator('[aria-checked="true"]:enabled')).waitFor();
      await toggle.click(); await expectCalls(page, 13);
      await page.evaluate(() => window.capabilityFixture.settleLast(true));
      await page.getByRole("alert").filter({ hasText: "合成保存失败" }).waitFor();
      assert.equal(await page.locator(".capabilities-content .t2-toast").count(), 0);
      assert.equal(await page.getByText("联系节奏：自然").count(), 1);
    }, true);
    await run("回顾结果固定位置，四状态和无历史均通过详情读取", async page => {
      await resolveFrom(page, 0);
      await page.getByRole("button", { name: "回顾往事，已开启", exact: true }).click();
      await expectCalls(page, 6); await resolveFrom(page, 5);
      const refresh = page.getByRole("button", { name: "刷新当前角色工作区", exact:true });
      await page.getByRole("button", {name:"尚未回顾",exact:true}).waitFor();
      const relativeY = () => page.locator(".capability-panel-actions").evaluate(element => element.getBoundingClientRect().top - element.closest("section").getBoundingClientRect().top);
      const initial = await relativeY();
      for (const [state,label] of [["ready","回顾已整理"],["no_material","暂无足够相关旧事"],["budget_paused","额度不足"],["model_failed","本次回顾未完成"]]) {
        await page.evaluate(state=>window.capabilityFixture.recallOutcome(state),state);
        const count=(await calls(page)).length;
        await refresh.click(); await expectCalls(page,count+5); await resolveFrom(page,count);
        const result=page.getByRole("button",{name:label,exact:true}); await result.waitFor();
        assert.equal(await relativeY(),initial);
        await result.click(); await page.getByRole("dialog").waitFor();
        assert.match(await page.getByRole("dialog").innerText(),/2026/);
        await page.getByRole("button",{name:"知道了",exact:true}).click();
      }
    });
    await run("回顾保存失败保留值，刷新超时保留旧值且恢复可修改", async page => {
      await resolveFrom(page,0);
      await page.getByRole("button", {name:"回顾往事，已开启",exact:true}).click();
      await expectCalls(page,6); await resolveFrom(page,5);
      const toggle=page.getByRole("switch",{name:"回顾往事",exact:true});
      await toggle.click(); await expectCalls(page,7);
      assert.equal(await toggle.getAttribute("aria-checked"),"true");
      await page.evaluate(()=>window.capabilityFixture.settleLast(true));
      await page.getByRole("alert").filter({hasText:"合成保存失败"}).waitFor();
      assert.equal(await toggle.getAttribute("aria-checked"),"true");
      assert.equal(await toggle.isDisabled(),true);
      await page.getByRole("button",{name:"刷新当前角色工作区",exact:true}).click(); await expectCalls(page,12);
      await page.clock.runFor(15000);
      await page.getByRole("alert").filter({hasText:"回顾设置读取超时"}).waitFor();
      assert.equal(await toggle.getAttribute("aria-checked"),"true");
      await page.getByRole("region", {name:"回顾往事详情",exact:true}).getByText("更新失败 · 暂显示旧值",{exact:true}).waitFor();
      await page.getByRole("button",{name:"刷新当前角色工作区",exact:true}).click(); await expectCalls(page,17);
      await resolveFrom(page,12); await page.getByRole("alert").waitFor({state:"detached"});
      await toggle.and(page.locator(":enabled")).waitFor();
      assert.equal(await toggle.isDisabled(),false);
      await resolveFrom(page,7); assert.equal((await calls(page)).length,17);
    },true);
    for (const kind of ["role","account"]) await run(`回顾${kind}切换不接纳旧面板迟到响应`,async page=>{
      await resolveFrom(page,0);
      await page.getByRole("button",{name:"回顾往事，已开启",exact:true}).click();
      await expectCalls(page,6);
      await page.evaluate(kind=>window.capabilityFixture.scope(kind),kind); await expectCalls(page,11);
      assert.equal((await calls(page))[5].aborted,true);
      await resolveFrom(page,6);
      await page.getByRole("button",{name:"尚未回顾",exact:true}).waitFor();
      await page.evaluate(()=>window.capabilityFixture.recallOutcome("model_failed"));
      await resolveFrom(page,5);
      assert.equal(await page.getByRole("button",{name:"本次回顾未完成",exact:true}).count(),0);
    });
    await run("兴趣读取超时保留旧值，刷新恢复且未知成本不显示实测零", async page => {
      await resolveFrom(page, 0);
      await page.getByRole("button", { name: "持续兴趣，未开启", exact: true }).click();
      await expectCalls(page, 6); await resolveFrom(page, 5);
      const toggle = page.getByRole("switch", { name: "启用持续兴趣项目", exact: true });
      await toggle.waitFor();
      await page.getByText("本周期 · 兴趣", { exact: true }).waitFor();
      await page.getByRole("button", { name: "明细", exact: true }).click();
      assert.match(await page.getByRole("dialog").innerText(), /用量未返回 · 未扣费/);
      await page.getByRole("button", { name: "知道了", exact: true }).click();
      await page.getByRole("button", { name: "刷新当前角色工作区", exact: true }).click(); await expectCalls(page, 11);
      await page.clock.runFor(15000);
      await page.getByRole("alert").filter({ hasText: "兴趣项目读取超时" }).waitFor();
      assert.equal(await toggle.isDisabled(), true);
      await page.getByText("未更新", { exact: true }).waitFor();
      assert.match(await page.locator(".credits-meter").innerText(), /本周期 · 兴趣/);
      await page.getByRole("button", { name: "刷新当前角色工作区", exact: true }).click(); await expectCalls(page, 16);
      await resolveFrom(page, 11); await page.getByRole("alert").waitFor({ state: "detached" });
      await page.locator('[aria-label="启用持续兴趣项目"]:enabled').waitFor();
      assert.equal(await toggle.isDisabled(), false);
    });
    await run("页面与兴趣读取同时同源失败只显示一条提示", async page => {
      await resolveFrom(page, 0);
      await page.getByRole("button", { name: "持续兴趣，未开启", exact: true }).click();
      await expectCalls(page, 6);
      await page.evaluate(() => window.capabilityFixture.rejectFrom(5));
      await page.getByRole("alert").filter({ hasText: "合成网络失败" }).waitFor();
      assert.equal(await page.getByRole("alert").count(), 1);
      await page.getByRole("button", { name: "关闭提示", exact: true }).click();
      assert.equal(await page.getByRole("alert").count(), 0, "关闭同源提示后不从面板重复出现");
    });
    await run("兴趣世界过期保存自动重读一次", async page => {
      await resolveFrom(page, 0);
      await page.getByRole("button", { name: "持续兴趣，未开启", exact: true }).click();
      await expectCalls(page, 6); await resolveFrom(page, 5);
      const toggle = page.getByRole("switch", { name: "启用持续兴趣项目", exact: true });
      await toggle.click(); await expectCalls(page, 7);
      await page.clock.runFor(15000);
      assert.equal((await calls(page)).at(-1).aborted, false, "读取期限不取消在途保存");
      await page.evaluate(() => window.capabilityFixture.staleLast());
      await expectCalls(page, 12);
      assert.equal((await calls(page)).at(-1).method, "GET");
      await resolveFrom(page, 7);
      await page.getByRole("alert").waitFor({ state: "detached" });
      await page.waitForFunction(() => !document.querySelector('[aria-label="启用持续兴趣项目"]')?.disabled);
      assert.equal(await toggle.isDisabled(), false);
      assert.equal((await calls(page)).length, 12);
    }, true);
    await run("兴趣项目终态与展示窗口按事实呈现", async page => {
      await resolveFrom(page, 0);
      await page.evaluate(() => window.capabilityFixture.projects(["complete", "abandon", null].map((end_reason, index) => ({
        title: "合成项目" + index, active: false, candidate: false, paused: false, end_reason, project: null,
        results: Array.from({ length: index === 0 ? 6 : 1 }, (_, seq) => ({ seq, title: "阶段" + seq, summary: "合成结果", date: "2026-10-20", time: "10:00", outcome: "advanced", review: null })),
      }))));
      await page.getByRole("button", { name: "持续兴趣，未开启", exact: true }).click();
      await expectCalls(page, 6); await resolveFrom(page, 5);
      for (const name of ["合成项目0 · 已完成", "合成项目1 · 不再继续", "合成项目2 · 已结束"])
        await page.getByRole("heading", { name, exact: true }).waitFor();
      await page.getByText("仅展示最近 3 个项目，暂停项目优先。", { exact: true }).waitFor();
      await page.getByRole("button", { name: "阶段成果 · 显示最近 6 条", exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: "阶段成果 · 1 条记录", exact: true }).count(), 2);
    });
    await run("归档角色标明已暂停，写入禁用但仍可打开明细", async page => {
      await resolveFrom(page, 0);
      await page.evaluate(() => window.capabilityFixture.scope("archived"));
      await page.getByRole("button", { name: "持续兴趣，未开启", exact: true }).click();
      await expectCalls(page, 6); await resolveFrom(page, 5);
      assert.match(await page.getByRole("combobox", { name: "能力所属角色" }).innerText(), /已暂停/);
      await page.getByRole("button", { name: "明细", exact: true }).click();
      await page.getByRole("dialog").waitFor();
      await page.getByRole("button", { name: "知道了", exact: true }).click();
      assert.equal(await page.getByRole("switch", { name: "启用持续兴趣项目", exact: true }).isDisabled(), true);
    });
    for (const kind of ["account", "session", "backend", "role", "world"]) await run(`${kind}切换释放旧读，迟到响应不进入新归属`, async page => {
      await page.evaluate(kind => window.capabilityFixture.scope(kind), kind); await expectCalls(page, 10);
      assert((await calls(page)).slice(0, 5).every(call => call.aborted));
      await resolveFrom(page, 5, 1);
      await page.getByText(/今日已进行 1 次/).waitFor();
      await resolveFrom(page, 0, 99);
      assert.doesNotMatch(await page.locator("#root").innerText(), /99 次/);
      assert.equal(await page.getByRole("alert").count(), 0);
    });
    await run("卸载取消仍在期限内的所有读取，晚到不能恢复页面", async page => {
      await page.evaluate(() => window.capabilityFixture.unmount());
      assert((await calls(page)).every(call => call.aborted));
      await resolveFrom(page, 0, 99);
      await page.clock.runFor(60000);
      assert.equal(await page.locator("#root").innerText(), "");
      assert.equal((await calls(page)).length, 5);
    });
  } finally { await browser?.close(); await server.close(); }
});
