// 真实关系面板的隔离读取回归：仅本机资源与受控 Promise，不访问业务服务或模型。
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
const output = resolve(process.env.T2_RELATIONSHIP_TEST_OUTPUT || resolve(root, "output/playwright/relationship-status-loading"), process.env.T2_RELATIONSHIP_TEST_RUN || "current");
mkdirSync(output, { recursive: true });
const virtual = "\0relationship-loading-fixture.tsx";
const source = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { RelationshipStatusSheet } from '~/components/chat/RelationshipStatusSheet';
import { relationshipApi, proactiveApi } from '~/lib/api';
import { useAuthStore } from '~/stores/authStore';
import { setStoredAuthTokens } from '~/lib/auth-tokens';
import { loadRuntimeConfig } from '~/lib/runtime-config';
import '~/app.css';
const requests = [], unexpected = [];
window.fetch = async input => {
  if (String(input).endsWith('/t2-config.json')) return new Response(JSON.stringify({backendPath:location.origin+'/synthetic-a'}));
  unexpected.push(String(input)); throw new Error('Only controlled reads are allowed');
};
await loadRuntimeConfig();
let account = 1;
const switchAccount = () => {
  setStoredAuthTokens({accessToken:'synthetic-access',refreshToken:'synthetic-refresh',sessionId:'synthetic-session-'+account});
  useAuthStore.setState({user:{user_id:'synthetic-owner-'+account},accessToken:'synthetic-access',refreshToken:'synthetic-refresh'});
};
switchAccount();
relationshipApi.fetchAggregate = (roleId, backendPath) => new Promise((resolve,reject)=>requests.push({roleId,backendPath,resolve,reject}));
proactiveApi.fetchPreferences = async () => ({enabled:false});
window.relationshipFixture = {requests,unexpected,finish:(id,ok,stage='stranger')=>{
  if (!ok) return requests[id].reject(new Error('受控读取失败'));
  requests[id].resolve(stage===null?null:{stage,relationship_track:'companion',valence:0,arousal:.5,control:.5,
    trust:.3,distance:.6,boundary:.5,total_messages:0,first_met_at:null,last_active_at:null,last_updated_at:null});
}};
function Fixture(){
 const [roleId,setRoleId]=useState(901),[backend,setBackend]=useState('/synthetic-a');
 window.relationshipFixture.scope=kind=>{if(kind==='role')setRoleId(id=>id===901?902:901);
   if(kind==='backend')setBackend(path=>path==='/synthetic-a'?'/synthetic-b':'/synthetic-a');
   if(kind==='account'){account++;switchAccount();}};
 return <MemoryRouter><main className='min-h-screen bg-background p-6'><h1>关系读取隔离回归</h1>
   <RelationshipStatusSheet enabled roleId={roleId} backendPath={location.origin+backend} roleName='合成角色'/>
 </main></MemoryRouter>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
`;
const server = await createServer({ configFile: false, envDir: false, root, appType: "custom", cacheDir: resolve(output, "vite-cache"),
  define: { __GAME_PUBLIC_BRAND__: JSON.stringify(validatePublicBrand(loadPublicBrand())) },
  optimizeDeps: { include: ["react", "react-dom/client", "react/jsx-runtime", "react-router", "radix-ui", "lucide-react", "zustand"] },
  resolve: { alias: { "~": resolve(root, "app") }, dedupe: ["react", "react-dom"] },
  plugins: [tailwindcss(), { name: "relationship-loading-fixture", resolveId: id => id === virtual ? virtual : null,
    load: id => id === virtual ? ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText : null,
    configureServer(vite) { vite.middlewares.use((request,response,next)=>{
      if(request.url==="/t2-config.json"){
        response.setHeader("Content-Type","application/json");response.end(JSON.stringify({backendPath:`http://${request.headers.host}/synthetic-a`}));return;
      }
      if(request.url!=="/")return next();
      void vite.transformIndexHtml("/", '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>关系读取隔离回归</title><div id="root"></div><script type="module" src="/@id/__x00__relationship-loading-fixture.tsx"></script></html>').then(html=>{
        response.setHeader("Content-Type","text/html; charset=utf-8");response.end(html);
      });
    }); },
  }], server: { host: "127.0.0.1", port: 0, strictPort: true },
});
let browser;
const results = [], errors = [], unexpected = [];
const waitRead = (page, count) => page.waitForFunction(count=>window.relationshipFixture.requests.length===count,count);
const finish = async (page,id,ok,stage) => {
  await page.evaluate(({ id, ok, stage }) => window.relationshipFixture.finish(id, ok, stage), { id, ok, stage });
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
};
const pill = page => page.getByRole("button", { name: "打开关系状态", exact: true });
const capture = async (page,name) => {
  const sheet=page.locator(".relationship-status-sheet");
  if(await sheet.count())await sheet.evaluate(async element=>{await Promise.all(element.getAnimations({subtree:true}).map(animation=>animation.finished.catch(()=>{})));});
  await page.screenshot({path:resolve(output,name)});
};
const check = async (page, label) => {
  await page.getByRole("heading", { name: label, exact: true }).waitFor();
  assert.equal(await page.getByText("相识中",{exact:true}).count(),0);
};
try {
  await server.listen();
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH}:{})});
  for (const mobile of [false,true]) {
    const context = await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1180,height:900},isMobile:mobile,hasTouch:mobile});
    await context.route("**/*",route=>{
      if(!route.request().url().startsWith(origin+"/")||route.request().method()!=="GET"){
        unexpected.push({method:route.request().method(),external:!route.request().url().startsWith(origin+"/")});return route.abort();
      }return route.continue();
    });
    /** @type {[string, (page: import("playwright").Page) => Promise<void>][]} */
    const cases = [
      ["loading-success-refresh-failure",async page=>{
        await pill(page).click();await waitRead(page,2);await check(page,"读取中");
        await capture(page,`${mobile?"mobile":"desktop"}-loading.png`);
        await finish(page,0,true,"trusted");await check(page,"读取中");
        await finish(page,1,true);await check(page,"陌生");
        await capture(page,`${mobile?"mobile":"desktop"}-success.png`);
        await page.getByRole("button",{name:"关闭面板",exact:true}).click();await waitRead(page,3);
        await pill(page).click();await waitRead(page,4);await finish(page,3,false);
        await check(page,"陌生");await page.getByText("关系状态刷新失败，仍显示上次读到的资料。",{exact:true}).waitFor();
        await finish(page,2,true,"bonded");await check(page,"陌生");
      }],
      ["initial-failure-retry-recovery",async page=>{
        await pill(page).click();await waitRead(page,2);await check(page,"读取中");await finish(page,1,false);
        await page.getByRole("heading",{name:"读取失败",exact:true}).waitFor();
        await capture(page,`${mobile?"mobile":"desktop"}-failure.png`);
        await page.getByRole("button",{name:"关闭面板",exact:true}).click();await waitRead(page,3);
        await pill(page).click();await waitRead(page,4);await finish(page,3,true,"close");
        await check(page,"亲近");
      }],
      ["unknown-stage-and-empty-record",async page=>{
        await pill(page).click();await waitRead(page,2);
        await finish(page,1,true,"future-stage");await check(page,"阶段未知");
        await page.getByRole("button",{name:"关闭面板",exact:true}).click();await waitRead(page,3);
        await pill(page).click();await waitRead(page,4);await finish(page,3,true,null);await check(page,"尚未读取");
        await page.getByText("尚未读取到关系状态，可重新打开面板重试。",{exact:true}).waitFor();
      }],
      .../** @type {const} */ (["role","backend","account"]).map(
        /** @returns {[string, (page: import("playwright").Page) => Promise<void>]} */
        scope=>[`${scope}-scope-late-response`,async page=>{
        await pill(page).click();await waitRead(page,2);
        await page.evaluate(scope=>window.relationshipFixture.scope(scope),scope);await waitRead(page,3);
        await page.getByRole("dialog", { name: "关系状态" }).waitFor({state:"hidden"});
        await pill(page).click();await waitRead(page,4);
        await finish(page,0,true,"bonded");await finish(page,1,true,"bonded");await check(page,"读取中");
        await finish(page,3,true,"stranger");await check(page,"陌生");
      }]),
    ];
    for(const [name,action] of cases){
      const page=await context.newPage();page.setDefaultTimeout(6000);
      page.on("pageerror",error=>errors.push(error.message));page.on("console",message=>{if(["error","warning"].includes(message.type()))errors.push(message.text());});
      page.on("response",response=>{if(response.status()>=400)errors.push(`${response.status()} ${new URL(response.url()).pathname}`);});
      try {
        await page.goto(origin,{waitUntil:"domcontentloaded"});await waitRead(page,1);
        assert.equal(await page.title(),"关系读取隔离回归");assert.equal(new URL(page.url()).origin,origin);
        assert.equal(await page.getByRole("heading",{name:"关系读取隔离回归",exact:true}).count(),1);
        assert.equal(await page.locator("vite-error-overlay").count(),0);
        await action(page);assert.deepEqual(await page.evaluate(()=>window.relationshipFixture.unexpected),[]);
        writeFileSync(resolve(output,`${mobile?"mobile":"desktop"}-${name}.ax.txt`),await page.locator("body").ariaSnapshot());
        results.push({viewport:mobile?"390x844":"1180x900",name,passed:true});
      }catch(error){results.push({viewport:mobile?"390x844":"1180x900",name,passed:false,error:error.message});}
      await page.close();
    }
    await context.close();
  }
} finally {
  await browser?.close();await server.close();
  const receipt={isolated_actual_component:true,browser_plugin:"not available",cases:results,console_errors:errors,unexpected_requests:unexpected,
    model_calls:0,account_writes:0,relationship_writes:0,real_screen_reader:"unverified",deployed_chat_gui:"unverified",own_browser_server_closed:true};
  writeFileSync(resolve(output,"receipt.json"),JSON.stringify(receipt,null,2)+"\n");console.log(JSON.stringify(receipt,null,2));
  if(!results.length||results.some(result=>!result.passed)||errors.length||unexpected.length)process.exitCode=1;
}
