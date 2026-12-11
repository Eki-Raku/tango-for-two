// 真实聊天内查找条、日历和筛选标签，合成账号/API；不访问业务后端，不代表人工视觉验收。
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const stores = `import {create} from "zustand";
export const useAuthStore=create(()=>({user:{user_id:"account-a"},sessionId:"session-a"}));`;
const entry = `import React from "react";
import {createRoot} from "react-dom/client";
import {ChatSearchBar} from "/app/components/chat/ChatSearchBar.tsx";
import {useChatSearchMode} from "/app/components/chat/chatSearchMode.ts";
const calls=[],located=[];
window.searchFixture={request:(path,options)=>new Promise((resolve,reject)=>calls.push({path,options,resolve,reject})),
  calls:()=>calls.map(({path,options})=>({path,body:JSON.parse(JSON.stringify(options.body)),session:options.expectedSessionId,aborted:Boolean(options.signal?.aborted)})),
  settle:(index,items)=>calls[index].resolve(Array.isArray(items)?{items,total:items.length===30?31:items.length,next_before_id:items.length===30?items.at(-1).id:null,upper_bound_id:100}:items), fail:index=>calls[index].reject(new Error("合成读取失败")),
  located:()=>located, mode:()=>{const s=useChatSearchMode.getState();return {active:s.active,query:s.query,currentId:s.currentId};}};
useChatSearchMode.getState().open();
function App(){const active=useChatSearchMode(s=>s.active);
return active?React.createElement(ChatSearchBar,{roleId:42,roleName:"合成角色",backendPath:"https://synthetic.invalid",
  displayTimezone:"Asia/Shanghai",onLocate:async id=>{located.push(id);}}):React.createElement("p",null,"已退出查找");}
createRoot(document.getElementById("root")).render(React.createElement(App));`;
const count = (page, n) => page.waitForFunction(n => window.searchFixture?.calls().length === n, n, { timeout: 3000 });
const calls = page => page.evaluate(() => window.searchFixture.calls());
const settle = (page, index, items) => page.evaluate(({ index, items }) => window.searchFixture.settle(index, items), { index, items });
const located = page => page.evaluate(() => window.searchFixture.located());
const status = page => page.getByRole("toolbar").getByRole("status").innerText();
const row = (id, message = `那句话 ${id}`) => ({ id, message, role: "assistant", chapter_id: 1, timestamp: Date.parse("2026-03-09T03:00:00Z") / 1000 });

test("聊天内查找：命中在主聊天里逐条跳转，日历只放行有记录的日子", { timeout: 60000 }, async context => {
  const virtual = {
    "search-entry": entry, "search-stores": stores,
    "search-core": "export const request=(...args)=>window.searchFixture.request(...args);",
    "search-session": "export const selectCurrentAuthSessionId=state=>state.sessionId;",
    "search-clock": "export const businessNow=()=>Date.now();export const businessDate=()=>new Date();",
  };
  const server = await createServer({ configFile: false, envDir: false, root, logLevel: "error",
    cacheDir: "node_modules/.vite/chat-history-search", optimizeDeps: { noDiscovery: true,
      include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime", "zustand", "lucide-react", "radix-ui",
        "@radix-ui/react-slot", "class-variance-authority", "clsx", "tailwind-merge", "react-day-picker", "react-day-picker/locale"] },
    resolve: { dedupe: ["react", "react-dom", "zustand"], alias: [
      { find: "~/stores/authStore", replacement: "virtual:search-stores" },
      { find: "~/lib/account-scope", replacement: "virtual:search-session" },
      { find: "~/lib/business-clock", replacement: "virtual:search-clock" },
      { find: "~", replacement: `${root}/app` },
    ] }, server: { host: "127.0.0.1", port: 0 },
    plugins: [{ name: "search-fixture", enforce: "pre", resolveId(id, importer) {
      if (id.startsWith("virtual:")) return "\0" + id.slice(8);
      if (id === "/search-entry.tsx") return "\0search-entry.tsx";
      if (id === "./core" && importer?.includes("/app/lib/api/chat.ts")) return "\0search-core";
    }, load(id) { return virtual[id === "\0search-entry.tsx" ? "search-entry" : id.slice(1)]; }, configureServer(vite) {
      vite.middlewares.use("/search-fixture", (_request, response) => {
        response.setHeader("Content-Type", "text/html");
        response.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>聊天内查找合成回归</title><style>button,input{min-height:44px}.chat-search-results{max-height:240px;overflow:auto}</style><div id="root"></div><script type="module" src="/search-entry.tsx"></script></html>');
      });
    } }],
  });
  let browser;
  const run = (name, scenario) => context.test(name, async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(3000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const origin = server.resolvedUrls.local[0];
    await page.route("**/*", route => new URL(route.request().url()).origin === new URL(origin).origin ? route.continue() : route.abort());
    try {
      await page.goto(`${origin}search-fixture`);
      await page.getByRole("search").waitFor();
      await scenario(page);
      assert.deepEqual(errors, []);
    } catch (error) { throw new Error(`${String(error)}; pageerrors=${JSON.stringify(errors)}`, { cause: error }); }
    finally { await page.close(); }
  });
  try {
    await server.listen(); browser = await chromium.launch({ headless: true });

    await run("关键字命中先跳到最近一条，上下箭头逐条定位并同步高亮", async page => {
      assert.equal((await calls(page)).length, 0);
      await page.getByLabel("聊天记录关键字").fill("那句话"); await count(page, 1);
      const [first] = await calls(page);
      assert.equal(first.path, "/chat/history/search");
      assert.equal(first.session, "session-a");
      assert.equal(first.body.query, "那句话");
      await settle(page, 0, [row(100), row(90), row(80)]);
      await page.waitForFunction(() => window.searchFixture.located().length === 1);
      assert.deepEqual(await located(page), [100]);
      assert.equal(await status(page), "第 1 / 共 3 条");
      await page.getByRole("button", { name: "更早的一条" }).click();
      assert.equal(await status(page), "第 2 / 共 3 条");
      await page.getByRole("button", { name: "更近的一条" }).click();
      assert.deepEqual(await located(page), [100, 90, 100]);
      assert.deepEqual(await page.evaluate(() => window.searchFixture.mode()), { active: true, query: "那句话", currentId: 100 });
      assert((await calls(page)).every(item => item.path !== "/chat/read-cursor"));
    });

    await run("改关键字取消旧请求，迟到结果不跳转", async page => {
      await page.getByLabel("聊天记录关键字").fill("旧"); await count(page, 1);
      await page.getByLabel("聊天记录关键字").fill("新的"); await count(page, 2);
      assert.equal((await calls(page))[0].aborted, true);
      await settle(page, 0, [row(70, "旧条件迟到")]);
      await settle(page, 1, [row(60, "新的那句")]);
      await page.waitForFunction(() => window.searchFixture.located().length === 1);
      assert.deepEqual(await located(page), [60]);
    });

    await run("列表里选最后一条后继续往前，用最后编号补一页", async page => {
      await page.getByLabel("聊天记录关键字").fill("那句话"); await count(page, 1);
      await settle(page, 0, Array.from({ length: 30 }, (_, index) => row(100 - index)));
      assert.equal(await status(page), "第 1 / 共 31 条");
      await page.getByRole("button", { name: "列表查看结果" }).click();
      await page.getByRole("button").filter({ hasText: "那句话 71" }).click();
      assert.equal(await status(page), "第 30 / 共 31 条");
      // Scrolling the last hit into view may already prefetch the next page.
      // Resolve that request before using navigation, which is disabled while loading.
      const prefetched = (await calls(page)).length === 2;
      if (!prefetched) {
        await page.getByRole("button", { name: "更早的一条" }).click(); await count(page, 2);
      }
      assert.equal((await calls(page))[1].body.before_id, 71);
      assert.equal((await calls(page))[1].body.upper_bound_id, 100);
      await settle(page, 1, { items: [row(60)], total: 31, next_before_id: null, upper_bound_id: 100 });
      if (prefetched) await page.getByRole("button", { name: "更早的一条" }).click();
      await page.waitForFunction(() => window.searchFixture.located().at(-1) === 60);
      assert.equal(await status(page), "第 31 / 共 31 条");
    });

    await run("筛选标签的类型与发言者会进入检索条件", async page => {
      await page.getByRole("button", { name: "筛选", exact: true }).click();
      await page.getByRole("button", { name: "动作", exact: true }).click(); await count(page, 1);
      assert.deepEqual((await calls(page))[0].body.message_types, ["action"]);
      await page.getByRole("button", { name: "我说的", exact: true }).click(); await count(page, 2);
      assert.equal((await calls(page))[1].body.sender, "user");
      assert.equal(await page.getByRole("button", { name: "我说的", exact: true }).getAttribute("aria-pressed"), "true");
    });

    await run("日历置灰没有记录的日子，点选即跳当天首句且不扫描分页", async page => {
      await page.getByRole("button", { name: "按日期跳转" }).click(); await count(page, 1);
      const month = await page.evaluate(() => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit" }).format(new Date()));
      const [days] = await calls(page);
      assert.equal(days.path, "/chat/history/days");
      assert.deepEqual(days.body, { role_id: 42, month, detailed: true });
      await settle(page, 0, { days: [{ date: `${month}-01`, count: 1050, first_message_id: 55 }] });
      const enabled = page.locator(".chat-search-calendar button[data-day]:not([disabled])");
      await page.waitForFunction(() => document.querySelectorAll(".chat-search-calendar button[data-day]:not([disabled])").length === 1);
      assert.equal((await enabled.innerText()).trim(), "1");
      await enabled.click();
      await page.waitForFunction(() => window.searchFixture.located().length === 1);
      assert.deepEqual(await located(page), [55]);
      assert.equal((await calls(page)).length, 1);
    });

    await run("失败有重试入口，Esc 退出查找并清掉高亮", async page => {
      await page.getByLabel("聊天记录关键字").fill("那句话"); await count(page, 1);
      await page.evaluate(() => window.searchFixture.fail(0));
      await page.getByRole("button", { name: "重试" }).click(); await count(page, 2);
      await settle(page, 1, [row(60)]);
      await page.waitForFunction(() => window.searchFixture.located().length === 1);
      await page.keyboard.press("Escape");
      await page.getByText("已退出查找").waitFor();
      assert.deepEqual(await page.evaluate(() => window.searchFixture.mode()), { active: false, query: "", currentId: null });
    });
  } finally { await browser?.close(); await server.close(); }
});
