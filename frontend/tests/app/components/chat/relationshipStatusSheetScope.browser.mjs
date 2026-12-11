// 真实关系面板与弹层的隔离浏览器验证；所有业务请求均为合成数据。
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const modules = {
  stores: `import {create} from "zustand";
    const partial=new URLSearchParams(location.search).get("scope")==="partial";
    export const useAuthStore=create(()=>({sessionId:"session-a",user:{user_id:101}}));
    export const useChatStore=create(()=>({conversationScopeByRoleId:partial?{7:{chapterId:1,lineageId:null}}:{}}));
    export const useFixtureStore=create(()=>({roleId:7}));`,
  account: `export const selectCurrentAuthSessionId=state=>state.sessionId;`,
  access: `export const useAccess=()=>({can:()=>true,canVisit:()=>false});`,
  scene: `export {Link as SceneLink} from "react-router";`,
  api: `export const relationshipApi={fetchAggregate:role=>window.fixture.request("aggregate",role)};
    export const proactiveApi={fetchPreferences:role=>window.fixture.request("preferences",role)};`,
  lifecycle: `export const relationshipLifecycleApi={};`,
  entry: `import React from "react";import {createRoot} from "react-dom/client";import {MemoryRouter} from "react-router";
    import {RelationshipStatusSheet} from "/app/components/chat/RelationshipStatusSheet.tsx";
    import {useAuthStore,useChatStore,useFixtureStore} from "virtual:stores";
    const requests=[];
    function settle(items,stage,enabled){items.forEach(item=>item.resolve(item.kind==="aggregate"?
      {stage,relationship_track:"companion",total_messages:0,first_met_at:null,valence:0,trust:0.5,distance:0.5}:{enabled}));}
    window.fixture={request:(kind,role)=>new Promise(resolve=>requests.push({kind,role,resolve})),
      count:()=>requests.length,kindsSince:n=>requests.slice(n).map(item=>item.kind),
      settleAll:(stage,enabled)=>settle(requests,stage,enabled),
      settleBefore:(n,stage,enabled)=>settle(requests.slice(0,n),stage,enabled),
      settleSince:(n,stage,enabled)=>settle(requests.slice(n),stage,enabled),
      scope:(chapterId,lineageId)=>useChatStore.setState(state=>({conversationScopeByRoleId:{...state.conversationScopeByRoleId,
        [useFixtureStore.getState().roleId]:{chapterId,lineageId}}})),
      change:kind=>{
        if(kind==="chapter")window.fixture.scope(2,"world-a");
        if(kind==="lineage")window.fixture.scope(2,"world-b");
        if(kind==="clear")useChatStore.setState({conversationScopeByRoleId:{}});
        if(kind==="account")useAuthStore.setState({user:{user_id:102}});
        if(kind==="session")useAuthStore.setState({sessionId:"session-b"});
        if(kind==="role")useFixtureStore.setState({roleId:8});
      }};
    function App(){const roleId=useFixtureStore(state=>state.roleId);
      return React.createElement(MemoryRouter,null,React.createElement(RelationshipStatusSheet,
        {enabled:true,roleId,roleName:"测试角色",backendPath:"http://127.0.0.1"}));}
    createRoot(document.getElementById("root")).render(React.createElement(App));`,
};

test("relationship panel keeps initial world hydration and closes on actual scope changes", { timeout: 60000 }, async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "t2-relationship-panel-"));
  const server = await createServer({ configFile: false, envDir: false, root, cacheDir, logLevel: "silent",
    optimizeDeps: { noDiscovery: true, include: ["react", "react/jsx-runtime", "react/jsx-dev-runtime", "react-dom", "react-dom/client", "zustand", "react-router", "radix-ui", "use-sync-external-store/shim"] },
    resolve: { dedupe: ["react", "react-dom", "zustand"], alias: [
      { find: "~/stores/authStore", replacement: "virtual:stores" },
      { find: "~/stores/chatStore", replacement: "virtual:stores" },
      { find: "~/lib/account-scope", replacement: "virtual:account" },
      { find: "~/features/access/AccessProvider", replacement: "virtual:access" },
      { find: "~/components/transition/SceneCut", replacement: "virtual:scene" },
      { find: "~/lib/api/relationship-lifecycle", replacement: "virtual:lifecycle" },
      { find: /^~\/lib\/api$/, replacement: "virtual:api" },
      { find: "~", replacement: `${root}/app` },
    ] }, server: { host: "127.0.0.1", port: 0 },
    plugins: [{ name: "relationship-panel-fixture", resolveId(id) { if (id.startsWith("virtual:")) return "\0" + id.slice(8); },
      load(id) { if (id.startsWith("\0")) return modules[id.slice(1)]; },
      configureServer(vite) { vite.middlewares.use("/fixture", (_req, res) => {
        res.setHeader("Content-Type", "text/html");
        res.end('<!doctype html><html><div id="root"></div><script type="module" src="/@id/__x00__entry"></script></html>');
      }); },
    }],
  });
  let browser;
  try {
    await server.listen(); browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    const origin = new URL(server.resolvedUrls.local[0]).origin;
    const errors = [], externalRequests = [], apiRequests = [];
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) { externalRequests.push(url.href); return route.abort(); }
      if (url.pathname === "/t2-config.json") return route.fulfill({ json: {} });
      if (url.pathname.startsWith("/api/")) { apiRequests.push(url.href); return route.abort(); }
      return route.continue();
    });
    page.on("pageerror", error => errors.push(error.message));
    const panel = page.getByRole("dialog", { name: "关系状态" });
    const trigger = page.getByRole("button", { name: "打开关系状态" });
    const pause = page.getByRole("button", { name: "先别主动联系我" });
    const waitForRequests = n => page.waitForFunction(n => window.fixture && ["aggregate", "preferences"].every(kind => window.fixture.kindsSince(n).includes(kind)), n);
    const flush = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const hydration = [];
    for (const scope of ["missing", "partial"]) {
      await page.goto(`${origin}/fixture?scope=${scope}`, { timeout: 20000 });
      await trigger.click(); await panel.waitFor({ state: "visible" }); await waitForRequests(0);
      await page.evaluate(() => window.fixture.settleAll("trusted", true));
      await pause.waitFor({ state: "visible" });
      assert.equal(await pause.isEnabled(), false, `${scope} 世界身份水合完成前不能开始影响预览`);
      const boundary = await page.evaluate(() => window.fixture.count());
      await page.evaluate(() => window.fixture.scope(1, "world-a")); await flush();
      const open = await panel.isVisible();
      hydration.push({ scope, open });
      if (open) {
        await waitForRequests(boundary);
        await page.evaluate(n => window.fixture.settleSince(n, "trusted", true), boundary);
        await pause.waitFor({ state: "visible" });
        assert.equal(await pause.isEnabled(), true);
      }
    }
    assert.deepEqual(hydration, [{ scope: "missing", open: true }, { scope: "partial", open: true }],
      "首次补齐世界信息后应保持面板打开");

    for (const kind of ["chapter", "lineage", "clear", "account", "session", "role"]) {
      const beforeRefresh = await page.evaluate(() => window.fixture.count());
      await page.getByRole("button", { name: "关闭面板" }).click(); await trigger.click();
      await panel.waitFor({ state: "visible" }); await waitForRequests(beforeRefresh);
      const boundary = await page.evaluate(() => window.fixture.count());
      await page.evaluate(kind => window.fixture.change(kind), kind);
      await panel.waitFor({ state: "hidden" }); await waitForRequests(boundary);
      const beforeOpen = await page.evaluate(() => window.fixture.count());
      await trigger.click(); await panel.waitFor({ state: "visible" }); await waitForRequests(beforeOpen);
      await page.evaluate(n => window.fixture.settleSince(n, "stranger", true), boundary);
      await page.getByRole("heading", { name: "陌生" }).waitFor({ state: "visible" });
      await pause.waitFor({ state: "visible" });
      await page.evaluate(n => window.fixture.settleBefore(n, "bonded", false), boundary); await flush();
      assert.equal(await page.getByRole("heading", { name: "陌生" }).isVisible(), true, `${kind} 切换后不得显示旧关系数据`);
      assert.equal(await pause.isVisible(), true, `${kind} 切换后不得采用旧主动联系设置`);
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(externalRequests, []);
    assert.deepEqual(apiRequests, []);
  } finally { await browser?.close(); await server.close(); await rm(cacheDir, { recursive: true, force: true }); }
});
