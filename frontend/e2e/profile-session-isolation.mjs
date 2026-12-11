// 挂载真实个人主页；账号和 API 回执使用隔离替身，不连接业务服务。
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
const output = resolve(process.env.T2_PROFILE_TEST_OUTPUT || resolve(root, "output/playwright/profile-session"));
mkdirSync(output, { recursive: true });
const entry = "\0profile-session-fixture.tsx";
const config = "\0profile-session-config";
const source = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import Profile from '~/pages/Profile/Profile';
import { authApi } from '~/lib/api';
import { AccessProvider } from '~/features/access/AccessProvider';
import { useAuthStore } from '~/stores/authStore';
import { setStoredAuthTokens } from '~/lib/auth-tokens';
import { loadRuntimeConfig } from '~/lib/runtime-config';
import '~/app.css';
await loadRuntimeConfig();
let owner = '甲';
const reads = [];
const profile = () => ({user_id:owner,user_name:'账号'+owner,email:owner+'@example.test',phone:null,display_timezone:'Asia/Shanghai'});
authApi.context = async () => { reads.push(owner); return {authenticated:true,user:profile()}; };
authApi.sessions = async () => [];
function change(next, session) {
  owner = next;
  setStoredAuthTokens({accessToken:'synthetic-'+session,refreshToken:'synthetic-refresh',sessionId:session},location.origin);
  useAuthStore.setState({user:profile(),accessToken:'synthetic-'+session,refreshToken:'synthetic-refresh',status:'authenticated'});
}
window.profileSessionFixture = {change,reads};
change('甲','session-a');
createRoot(document.getElementById('root')).render(<MemoryRouter><AccessProvider><Profile/></AccessProvider></MemoryRouter>);
`;
const server = await createServer({ configFile: false, envDir: false, root, appType: "custom", cacheDir: resolve(output, "vite-cache"),
  define: { __GAME_PUBLIC_BRAND__: JSON.stringify(validatePublicBrand(loadPublicBrand())) },
  optimizeDeps: { entries: [], include: ["react", "react-dom/client", "react/jsx-runtime", "react-router", "radix-ui", "lucide-react", "zustand"] },
  resolve: { alias: { "~/hooks/useAppConfig": config, "~": resolve(root, "app") }, dedupe: ["react", "react-dom"] },
  plugins: [tailwindcss(), { name: "profile-session-fixture",
    resolveId: id => [entry, config].includes(id) ? id : null,
    load: id => id === config ? 'export const useAppConfig = () => ({backendPath:location.origin,mode:"web",remoteReady:true});'
      : id === entry ? ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText : null,
    configureServer(vite) { vite.middlewares.use((request, response, next) => {
      if (request.url === "/t2-config.json") { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({backendPath:`http://${request.headers.host}`})); return; }
      if (request.url !== "/") return next();
      void vite.transformIndexHtml("/", '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><div id="root"></div><script type="module" src="/@id/__x00__profile-session-fixture.tsx"></script></html>').then(html => {
        response.setHeader("Content-Type", "text/html; charset=utf-8"); response.end(html);
      });
    }); },
  }], server: { host: "127.0.0.1", port: 0 },
});
let browser;
const errors = [], unexpected = [];
try {
  await server.listen();
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: {width:390,height:844} });
  page.on("pageerror", error => { errors.push(error.message); console.error(error.message); });
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && url.pathname === "/api/access/me" && route.request().method() === "GET") {
      return route.fulfill({ json: { code: 200, data: { permissions: ["profile.view", "profile.manage"], menus: [] } } });
    }
    if (url.origin === origin && url.pathname === "/api/account/data" && route.request().method() === "GET") {
      return route.fulfill({ json: { code: 200, data: { account_status: "active", tasks: [] } } });
    }
    if (url.origin !== origin || url.pathname.startsWith("/api/") || route.request().method() !== "GET") {
      unexpected.push(url.pathname); return route.abort();
    }
    return route.continue();
  });
  await page.goto(origin);
  await page.getByRole("heading", { name:"账号甲", exact:true }).waitFor();
  await page.getByRole("button", {name:"编辑资料",exact:true}).click();
  await page.getByRole("dialog").waitFor();
  await page.evaluate(() => window.profileSessionFixture.change('乙','session-b'));
  await page.getByRole("heading", { name:"账号乙", exact:true }).waitFor();
  assert.equal(await page.getByRole("dialog").count(),0);
  assert.equal(await page.getByText("账号甲",{exact:true}).count(),0);
  await page.getByRole("button", {name:"编辑资料",exact:true}).click();
  await page.getByRole("dialog").waitFor();
  await page.evaluate(() => window.profileSessionFixture.change('乙','session-c'));
  await page.waitForFunction(() => window.profileSessionFixture.reads.length === 3);
  assert.equal(await page.getByRole("dialog").count(),0);
  assert.deepEqual(errors,[]);
  assert.deepEqual(unexpected,[]);
  await page.screenshot({path:resolve(output,"profile-account-b.png")});
  writeFileSync(resolve(output,"verification.json"),JSON.stringify({accountSwitch:true,sessionSwitch:true,realApiCalls:0,errors,unexpected},null,2));
  console.log("PASS: profile account/session changes clear previous dialogs and reload account data");
} finally {
  await browser?.close();
  await server.close();
}
