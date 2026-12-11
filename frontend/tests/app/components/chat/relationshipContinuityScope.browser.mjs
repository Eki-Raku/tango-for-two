// 实际 React hook 的隔离浏览器验证，不调用真实业务接口。
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const modules = {
  stores: `import {create} from "zustand";
    export const useAuthStore=create(()=>({sessionId:"session-a"}));
    export const useChatStore=create(()=>({conversationScopeByRoleId:{7:{chapterId:1,lineageId:"world-a"}}}));`,
  account: `export const selectCurrentAuthSessionId=state=>state.sessionId;`,
  api: `export const relationshipApi={fetchPolicy:()=>window.fixture.request("relationship")};
    export const memoryApi={fetchDashboard:()=>window.fixture.request("dashboard")};`,
  entry: `import React from "react";import {createRoot} from "react-dom/client";
    import {useRelationshipContinuity} from "/app/components/chat/useRelationshipContinuity.ts";
    import {useAuthStore,useChatStore} from "virtual:stores";
    const pending=[];let latest;
    window.fixture={request:kind=>new Promise((resolve,reject)=>pending.push({kind,resolve,reject})),
      count:()=>pending.length,
      world:()=>useChatStore.setState({conversationScopeByRoleId:{7:{chapterId:2,lineageId:"world-b"}}}),
      session:()=>useAuthStore.setState({sessionId:"session-b"}),
      refresh:()=>latest.refresh(),
      settle:(start,label,fail=false)=>pending.slice(start,start+2).forEach(item=>fail?item.reject(new Error("合成读取失败")):item.resolve({label:label+"-"+item.kind}))};
    function App(){latest=useRelationshipContinuity({enabled:true,accountId:"synthetic",roleId:7,backendPath:"https://synthetic.invalid"});
      return React.createElement("pre",{id:"snapshot"},JSON.stringify(latest));}
    createRoot(document.getElementById("root")).render(React.createElement(App));`,
};

test("world and session changes discard prior continuity snapshots and late replies", { timeout: 30000 }, async () => {
  const server = await createServer({ configFile: false, envDir: false, root, logLevel: "silent",
    cacheDir: "node_modules/.vite/continuity-scope-test",
    optimizeDeps: { noDiscovery: true, include: ["react", "react-dom/client", "zustand"] },
    resolve: { dedupe: ["react", "react-dom", "zustand"], alias: [
      { find: "~/stores/authStore", replacement: "virtual:stores" },
      { find: "~/stores/chatStore", replacement: "virtual:stores" },
      { find: "~/lib/account-scope", replacement: "virtual:account" },
      { find: /^~\/lib\/api$/, replacement: "virtual:api" },
      { find: "~", replacement: `${root}/app` },
    ] }, server: { host: "127.0.0.1", port: 0 },
    plugins: [{ name: "continuity-scope-fixture", resolveId(id) { if (id.startsWith("virtual:")) return "\0" + id.slice(8); },
      load(id) { if (id.startsWith("\0")) return modules[id.slice(1)]; },
      configureServer(vite) { vite.middlewares.use("/fixture", (_req, res) => {
        res.setHeader("Content-Type", "text/html");
        res.end('<!doctype html><html><div id="root"></div><script type="module" src="/@id/__x00__entry"></script></html>');
      }); },
    }],
  });
  let browser;
  const errors = [];
  try {
    await server.listen(); browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    const origin = new URL(server.resolvedUrls.local[0]).origin;
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${origin}/fixture`);
    const count = n => page.waitForFunction(n => window.fixture?.count() === n, n);
    const snapshot = async () => JSON.parse(await page.locator("#snapshot").innerText());
    const settled = label => page.waitForFunction(label => JSON.parse(document.querySelector("#snapshot").textContent).relationship?.label === label, label);
    await count(2);
    await page.evaluate(() => window.fixture.world()); await count(4);
    assert.equal((await snapshot()).dashboard, null);
    await page.evaluate(() => window.fixture.settle(2, "new-world")); await settled("new-world-relationship");
    await page.evaluate(() => window.fixture.settle(0, "old-world"));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    assert.equal((await snapshot()).dashboard.label, "new-world-dashboard");
    await page.evaluate(() => window.fixture.refresh()); await count(6);
    assert.equal((await snapshot()).dashboard.label, "new-world-dashboard", "同世界刷新保留可用资料");
    await page.evaluate(() => window.fixture.session()); await count(8);
    assert.equal((await snapshot()).relationship, null, "新会话不能沿用旧缓存");
    await page.evaluate(() => { window.fixture.settle(6, "new-session", true); window.fixture.settle(4, "old-session"); });
    await page.waitForFunction(() => JSON.parse(document.querySelector("#snapshot").textContent).dashboardFailed);
    assert.equal((await snapshot()).relationship, null);
    assert.equal((await snapshot()).dashboard, null);
    await page.evaluate(() => window.fixture.refresh()); await count(10);
    await page.evaluate(() => window.fixture.settle(8, "recovered")); await settled("recovered-relationship");
    assert.equal((await snapshot()).dashboard.label, "recovered-dashboard");
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await server.close(); }
});
