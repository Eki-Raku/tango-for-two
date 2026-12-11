// 用真实React/Chromium运行表情读取竞态；仅本机受控GET边界，不发送或上传。
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import ts from "typescript";
import { loadPublicBrand, validatePublicBrand } from "../scripts/public-brand.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = resolve(process.env.T2_UX019_OUTPUT || "../runtime/game-experience-ux019-pro-20261012/browser");
mkdirSync(output, { recursive: true });
const virtual = "\0ux019-fixture.tsx";
const config = "\0sticker-access-config";
const source = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { ChatComposer } from '~/components/chat/ChatComposer';
import { userStickerApi } from '~/lib/api';
import { useAuthStore } from '~/stores/authStore';
import { AccessProvider, useAccess } from '~/features/access/AccessProvider';
import { setStoredAuthTokens } from '~/lib/auth-tokens';
import { loadRuntimeConfig } from '~/lib/runtime-config';
import '~/app.css';
await loadRuntimeConfig();
const requests = [];
window.chatStickerFixture = { requests, sent: 0 };
setStoredAuthTokens({accessToken:'synthetic',refreshToken:'synthetic-refresh',sessionId:'fixture'},location.origin);
useAuthStore.setState({user:{user_id:'synthetic-ux019-owner'},accessToken:'synthetic',refreshToken:'synthetic-refresh',status:'authenticated'});
userStickerApi.list = (backendPath) => new Promise((resolve, reject) => requests.push({backendPath, resolve, reject}));
window.chatStickerFixture.finish = (id, ok, label='新列表') => {
  const request = requests[id];
  if (ok) request.resolve(label ? [{id:42, library_scope:'account', mime_type:'image/png', size_bytes:1, label,
    asset_url:window.location.origin+'/__ux019-sticker.svg'}] : []);
  else request.reject(new Error('受控读取失败'));
};
function Composer(props) {
 const access=useAccess();
 return <ChatComposer {...props} disabled={!access.can('chat.send')} stickerLibraryDisabled={false}/>;
}
function Fixture() {
 const [roleId, setRoleId] = useState(201);
 const [backend, setBackend] = useState('/synthetic-a');
 const [revision, setRevision] = useState(0);
 const [value, setValue] = useState('保留合成草稿');
 return <MemoryRouter><AccessProvider><main className='relative flex h-screen flex-col bg-background p-8'>
  <h1>表情读取定向合成页面</h1>
  <button onClick={()=>setRoleId(id=>id===201?202:201)}>切换合成角色</button>
  <button onClick={()=>setBackend(path=>path==='/synthetic-a'?'/synthetic-b':'/synthetic-a')}>切换合成后端</button>
  <button onClick={()=>{useAuthStore.setState({user:{user_id:'synthetic-ux019-other'}});setRevision(n=>n+1)}}>切换合成账号</button>
  <p data-fixture-scope>{roleId}:{backend}:{revision}</p>
  <div className='mt-auto'><Composer value={value} onChange={setValue} onSend={()=>window.chatStickerFixture.sent++}
    roleId={roleId} backendPath={window.location.origin+backend} onSendSticker={()=>window.chatStickerFixture.sent++}/></div>
 </main></AccessProvider></MemoryRouter>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
`;
const server = await createServer({
  configFile: false, root, appType: "custom", cacheDir: resolve(output, "vite-cache"),
  define: { __GAME_PUBLIC_BRAND__: JSON.stringify(validatePublicBrand(loadPublicBrand())) },
  optimizeDeps: { entries: [], include: ["react", "react-dom/client", "react/jsx-runtime", "react-router", "radix-ui", "lucide-react", "zustand"] },
  resolve: { alias: { "~/hooks/useAppConfig": config, "~": resolve(root, "app") }, dedupe: ["react", "react-dom"] },
  plugins: [tailwindcss(), {
    name: "ux019-local-fixture", resolveId: id => [virtual, config].includes(id) ? id : null,
    load: id => id === config ? 'export const useAppConfig = () => ({backendPath:location.origin});'
      : id === virtual ? ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText : null,
    configureServer(vite) {
      vite.middlewares.use((request, response, next) => {
        if (request.url === "/t2-config.json") {
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify({backendPath:`http://${request.headers.host}`})); return;
        }
        if (request.url === "/__ux019-sticker.svg") {
          response.setHeader("Content-Type", "image/svg+xml");
          response.end('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#f2c230"/></svg>');
          return;
        }
        if (request.url !== "/") return next();
        void vite.transformIndexHtml("/", `<html lang="zh-CN"><meta charset="utf-8"><title>UX019隔离技术回归</title><div id="root"></div><script type="module" src="/@id/__x00__ux019-fixture.tsx"></script></html>`).then(html => {
          response.setHeader("Content-Type", "text/html; charset=utf-8"); response.end(html);
        });
      });
    },
  }],
  server: { host: "127.0.0.1", port: 0 },
});
let browser;
const results = [], unexpected = [];
let permissions = [];
async function changePermissions(page, next) {
  permissions = next;
  await page.evaluate(() => window.dispatchEvent(new Event('t2:access-denied')));
}
const finish = async (page, id, ok, label) => {
  await page.evaluate(({ id, ok, label }) => window.chatStickerFixture.finish(id, ok, label), { id, ok, label });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
};
const open = async page => {
  await page.getByRole("button", { name: "选择表情包", exact: true }).click();
};
const twoReads = async page => {
  await open(page);
  await page.waitForFunction(() => window.chatStickerFixture.requests.length === 1);
  await open(page); await open(page);
  await page.waitForFunction(() => window.chatStickerFixture.requests.length === 2);
};
const freshList = page => page.getByRole("button", { name: "发送新列表", exact: true });

try {
  await server.listen();
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ headless: true, channel: process.env.T2_BROWSER_CHANNEL || "chrome" });
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  await context.route("**/*", route => {
    const request = route.request();
    if (request.url() === origin + "/api/access/me") return route.fulfill({json:{code:200,msg:"ok",data:{permissions,menus:[]}}});
    if (!request.url().startsWith(origin+"/") || request.method() !== "GET") {
      unexpected.push({ method: request.method(), external: !request.url().startsWith(origin+"/") });
      return route.abort();
    }
    return route.continue();
  });
  /** @type {[string, (page: import("playwright").Page) => Promise<void>][]} */
  const cases = [
    ["manage permission does not require sending permission", async page => {
      await changePermissions(page, ["chat.view", "chat.stickers.view", "chat.stickers.manage"]);
      await page.getByRole("button",{name:"发送",exact:true}).waitFor();
      await page.waitForFunction(()=>document.querySelector('textarea')?.disabled);
      await open(page); await page.waitForFunction(() => window.chatStickerFixture.requests.length === 1); await finish(page, 0, true);
      assert.ok(await freshList(page).isDisabled());
      await page.getByRole("button", {name:"管理",exact:true}).click();
      await page.getByRole("button", {name:"编辑新列表",exact:true}).click();
      await page.getByLabel("表情名称", {exact:true}).waitFor();
      assert.ok(await page.getByRole("button", {name:"保存名称",exact:true}).isEnabled());
    }],
    ["read-only keeps selection without management controls", async page => {
      await changePermissions(page, ["chat.view", "chat.send", "chat.stickers.view"]);
      await open(page); await page.waitForFunction(() => window.chatStickerFixture.requests.length === 1); await finish(page, 0, true);
      await page.getByRole("button", { name: "添加我的表情", exact: true }).waitFor({state:"hidden"});
      assert.equal(await page.getByRole("button", { name: "管理", exact: true }).count(), 0);
      assert.ok(await freshList(page).isEnabled());
    }],
    ["revoked manage closes editing; revoked view closes library", async page => {
      await open(page); await page.waitForFunction(() => window.chatStickerFixture.requests.length === 1); await finish(page, 0, true);
      await page.getByRole("button", { name: "管理", exact: true }).click();
      await page.getByRole("button", { name: "编辑新列表", exact: true }).click();
      await page.getByLabel("表情名称", {exact:true}).waitFor();
      await changePermissions(page, ["chat.view", "chat.send", "chat.stickers.view"]);
      await page.getByLabel("表情名称", {exact:true}).waitFor({state:"hidden"});
      assert.equal(await page.getByRole("button", {name:"删除新列表",exact:true}).count(),0);
      assert.ok(await freshList(page).isEnabled());
      await changePermissions(page, ["chat.view", "chat.send"]);
      await page.getByRole("button", {name:"选择表情包",exact:true}).waitFor({state:"hidden"});
      assert.equal(await page.getByRole("region", {name:"我的表情",exact:true}).count(),0);
      assert.equal(await page.evaluate(()=>window.chatStickerFixture.requests.length),1);
    }],
    ["new success survives old failure", async page => {
      await twoReads(page); await finish(page, 1, true); assert.equal(await freshList(page).count(), 1);
      await finish(page, 0, false); assert.equal(await freshList(page).count(), 1); assert.equal(await page.getByRole("alert").count(), 0);
      await page.waitForFunction(() => {
        const image = document.querySelector('button[aria-label="发送新列表"] img');
        return image instanceof HTMLImageElement && image.naturalWidth > 0;
      });
    }],
    ["new failure survives old success", async page => {
      await twoReads(page); await finish(page, 1, false); await finish(page, 0, true, "旧列表");
      assert.equal(await page.getByRole("alert").count(), 1); assert.equal(await page.getByRole("button", { name: "发送旧列表" }).count(), 0);
    }],
    ["old finally cannot end new loading", async page => {
      await twoReads(page); await finish(page, 0, true, "");
      assert.equal(await page.getByRole("status").filter({hasText:"正在读取我的表情"}).count(), 1);
      await finish(page, 1, true); assert.equal(await freshList(page).count(), 1);
    }],
    ["current error can retry without sends and retains draft", async page => {
      await open(page); await page.waitForFunction(() => window.chatStickerFixture.requests.length === 1); await finish(page, 0, false);
      await page.getByRole("button", { name: "重试读取我的表情", exact: true }).click();
      await page.waitForFunction(() => window.chatStickerFixture.requests.length === 2); await finish(page, 1, true);
      assert.equal(await freshList(page).count(), 1); assert.equal(await page.getByRole("alert").count(), 0);
    }],
    ["role ABA fences an older response", async page => {
      await open(page); await page.waitForFunction(() => window.chatStickerFixture.requests.length === 1);
      await page.getByRole("button", { name: "切换合成角色" }).click();
      await page.getByRole("button", { name: "切换合成角色" }).click();
      await open(page); await page.waitForFunction(() => window.chatStickerFixture.requests.length === 2); await finish(page, 1, true);
      await finish(page, 0, false); assert.equal(await freshList(page).count(), 1);
    }],
    ["backend change discards in-flight state", async page => {
      await open(page); await page.waitForFunction(() => window.chatStickerFixture.requests.length === 1);
      await page.getByRole("button", { name: "切换合成后端" }).click();
      await finish(page, 0, false); await open(page);
      assert.equal(await page.getByRole("alert").count(), 0);
      await page.waitForFunction(() => window.chatStickerFixture.requests.length === 2); await finish(page, 1, true);
      assert.equal(await freshList(page).count(), 1);
    }],
    ["account change cannot inherit an old list", async page => {
      await open(page); await page.waitForFunction(() => window.chatStickerFixture.requests.length === 1);
      await page.getByRole("button", { name: "切换合成账号" }).click();
      await finish(page, 0, true, "旧账号列表"); await open(page);
      assert.equal(await page.getByRole("button", { name: "发送旧账号列表" }).count(), 0);
      await page.waitForFunction(() => window.chatStickerFixture.requests.length === 2); await finish(page, 1, true);
      assert.equal(await freshList(page).count(), 1);
    }],
  ];
  for (let index = 0; index < cases.length; index++) {
    const [name, action] = cases[index], page = await context.newPage();
    page.setDefaultTimeout(5000);
    try {
      permissions = ["chat.view", "chat.send", "chat.stickers.view", "chat.stickers.manage"];
      await page.goto(origin, { waitUntil: "domcontentloaded" });
      await page.getByRole("button", { name: "选择表情包", exact: true }).waitFor({ timeout: 20000 });
      await action(page);
      assert.equal(await page.getByLabel("聊天输入").inputValue(), "保留合成草稿");
      assert.equal(await page.evaluate(() => window.chatStickerFixture.sent), 0);
      results.push({ name, passed: true });
    } catch (error) { results.push({ name, passed: false, error: error.message }); }
    await page.screenshot({ path: resolve(output, `case-${index+1}.png`) });
    await page.close();
    if (!results.at(-1).passed) break;
  }
  assert.equal(unexpected.length, 0, "only local GET resources are allowed");
} finally {
  await browser?.close(); await server.close();
  const receipt = { isolated_actual_component: true, cases: results, real_provider_calls: 0, sends: 0, uploads: 0, browser: "Browser plugin not available; regular Playwright",
    unexpected_requests: unexpected, own_browser_server_closed: true, normal_game_gui: "unverified" };
  writeFileSync(resolve(output, "receipt.json"), JSON.stringify(receipt, null, 2)+"\n");
  console.log(JSON.stringify(receipt, null, 2));
  if (!results.length || results.some(result => !result.passed)) process.exitCode = 1;
}
