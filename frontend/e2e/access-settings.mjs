// 真实设置组件与权限 Provider；仅替换账号和 HTTP 回执，不调用业务服务。
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import ts from "typescript";
import { checkAndroidPermissionChanges } from "./android-push-permission.mjs";
import { loadPublicBrand, validatePublicBrand } from "../scripts/public-brand.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = resolve(process.env.T2_ACCESS_OUTPUT || resolve(root, "output/playwright/access-settings"));
mkdirSync(out, { recursive: true });
const cycle = {
  id: "fixture-cycle", configured: true,
  starts_at: new Date(Date.now() - 86_400_000).toISOString(),
  ends_at: new Date(Date.now() + 29 * 86_400_000).toISOString(),
  grant: "1", settled: "0.25", available: "0.75",
};
const totals = { calls: 1, credits: "0.25", pending_reconcile_calls: 0, measured_tokens: 2000, unknown_calls: 0, byok_calls: 0, byok_tokens: 0 };
const roleUsage = { cycle, scope: "role", unattributed_calls: 0, total: totals, nodes: [] };
const entry = "\0access-settings-fixture.tsx", config = "\0access-settings-config";
const source = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router';
import Settings from '~/pages/Settings/Settings';
import { AccessProvider, AccessRouteBoundary, useAccess } from '~/features/access/AccessProvider';
import { TaskMemoryDetails } from '~/pages/Tasks/TaskMemoryDetails';
import { RelationshipCognitionPanel } from '~/components/role/RelationshipCognitionPanel';
import { CapabilityUsage } from '~/pages/Capabilities/CapabilityUsage';
import '~/pages/Capabilities/capabilities.css';
import { MemorySourceMaterials } from '~/features/memory/MemorySourceMaterials';
import AndroidOnlinePush, { AndroidOnlinePushProvider } from '~/pages/OnlineGame/AndroidOnlinePush';
import { useAuthStore } from '~/stores/authStore';
import { setStoredAuthTokens } from '~/lib/auth-tokens';
import { loadRuntimeConfig } from '~/lib/runtime-config';
import '~/app.css';
await loadRuntimeConfig();
setStoredAuthTokens({accessToken:'synthetic',refreshToken:'synthetic-refresh',sessionId:'fixture'},location.origin);
useAuthStore.setState({user:{user_id:'fixture',user_name:'验收账号',role:'user'},accessToken:'synthetic',refreshToken:'synthetic-refresh',status:'authenticated'});
function Content(){
  const {pathname:path,search}=useLocation(), access=useAccess();
  if(path==='/settings' && search==='?fixture=android-push')return <AndroidOnlinePushProvider><AndroidOnlinePush/></AndroidOnlinePushProvider>;
  if(path==='/tasks')return <TaskMemoryDetails task={{task_id:'fixture-trace',role_id:1,title:'合成任务'}} onLocate={async()=>{throw new Error('本例不应定位')}}/>;
  if(path==='/capabilities' && search==='?panel=usage')return <CapabilityUsage roleName="验收角色" data={${JSON.stringify(roleUsage)}} onRefresh={()=>{}}/>;
  if(path==='/capabilities')return <RelationshipCognitionPanel roleId={1} backendPath={location.origin} enabled canManage={access.can('capabilities.manage')} onNotice={()=>{}}/>;
  if(path==='/memory')return <MemorySourceMaterials record={{id:1,role_id:1,memory_type:'long_term',lineage_id:'world',current_revision_id:'rev'}} backendPath={location.origin} displayTimezone="Asia/Shanghai"/>;
  return <Settings/>;
}
const router=createMemoryRouter([{path:'*',element:<AccessProvider><AccessRouteBoundary><Content/></AccessRouteBoundary></AccessProvider>}],{initialEntries:['/settings?tab=models']});
window.accessSettingsFixture={go:path=>router.navigate(path)};
createRoot(document.getElementById('root')).render(<React.StrictMode><div style={{height:'100dvh',padding:16}}><RouterProvider router={router}/></div></React.StrictMode>);
`;
const server = await createServer({ configFile: false, envDir: false, root, appType: "custom", cacheDir: resolve(out, "vite-cache"),
  define: { __GAME_PUBLIC_BRAND__: JSON.stringify(validatePublicBrand(loadPublicBrand())) },
  optimizeDeps: { entries: [], include: ["react", "react-dom/client", "react/jsx-runtime", "react-router", "radix-ui", "lucide-react", "zustand"] },
  resolve: { alias: { "~/hooks/useAppConfig": config, "@t2/ui": resolve(root, "app/design-system/ui"), "~": resolve(root, "app") }, dedupe: ["react", "react-dom"] },
  plugins: [tailwindcss(), { name: "access-settings-fixture", resolveId: id => [entry, config].includes(id) ? id : null,
    load: id => id === config ? 'export const useAppConfig = () => ({backendPath:location.origin,mode:"web",remoteReady:true,theme:"light"});'
      : id === entry ? ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText : null,
    configureServer(vite) { vite.middlewares.use((req, res, next) => {
      if (req.url === "/t2-config.json") { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({backendPath:`http://${req.headers.host}`})); return; }
      if (req.url !== "/") return next();
      void vite.transformIndexHtml("/", '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><div id="root"></div><script type="module" src="/@id/__x00__access-settings-fixture.tsx"></script></html>').then(html => { res.setHeader("Content-Type", "text/html"); res.end(html); });
    }); },
  }], server: { host: "127.0.0.1", port: 0 },
});
const limits = {daily_tokens:100000,background_tokens:10000,daily_calls:100,background_calls:20};
const group = {id:1,code:"base",name:"基础组",builtin:true,enabled:true,package_id:1,package_revision_id:1,limits,expires_at:null,credits_per_cycle:"20"};
const tokenPrice = (input_per_1m, output_per_1m) => ({ mode: "token", input_per_1m, output_per_1m });
const requestPrice = unit_rate => ({ mode: "request", unit_rate });
const prices = {
  chat: tokenPrice("0.01", "0.02"), image: requestPrice("25"), vision: requestPrice("0.05"),
  intent: tokenPrice("0.02", "0.04"), rerank: tokenPrice("0.05", "0"), web_search: null,
};
const visionModel = "platform-vision-independent-model-with-a-long-name-for-narrow-viewports";
const editablePurposes = ["chat", "intent", "memory", "vision", "image", "calendar", "schedule", "life", "diary", "contact", "workshop", "deep_recall"];
const readonlyPurposes = ["web_search", "rerank", "embedding"];
const routes = ["chat","intent","memory","web_search","embedding","rerank","image","vision"].map(purpose=>({
  purpose, model_name:purpose === "vision" ? visionModel : `platform-${purpose}`, thinking:false,
  web_search_adapter:purpose === "web_search" ? "search_api" : "", pricing:prices[purpose],
}));
const platformPackage = {id:1,name:"基础模型包",revision_id:1,routes};
const offers = [
  {
    id: 2, name: "创作套餐", group_id: 2, duration_days: 30, enabled: true, sort_order: 1,
    group: { ...group, id: 2, code: "creator", name: "创作组", package_id: 2, package_revision_id: 5, credits_per_cycle: "3" },
    routes: [
      { purpose: "chat", model_name: "creator-chat", pricing: tokenPrice("0.03", "0.07") },
      { purpose: "image", model_name: "creator-image", pricing: requestPrice("7") },
      { purpose: "vision", model_name: "creator-vision", pricing: requestPrice("1") },
      { purpose: "web_search", model_name: "creator-search-internal-label", web_search_adapter: "search_api", pricing: null },
    ],
  },
  {
    id: 3, name: "图像套餐", group_id: 3, duration_days: 30, enabled: true, sort_order: 2,
    group: { ...group, id: 3, code: "image", name: "图像组", package_id: 3, package_revision_id: 6, credits_per_cycle: "130" },
    routes: [{ purpose: "image", model_name: "image-only", pricing: requestPrice("13") }],
  },
];
const basePermissions = ["settings.view","settings.manage","settings.models.view","models.personal","settings.usage.view","settings.about.view","packages.view"];
const state = { connections: [], personal: [], recallMode: "hybrid",
  writes: [], calls: [], extraPermissions: [], traceReads: 0 };
const userRole = { id: 1, code: "user", name: "普通用户", level: 0, builtin: true, enabled: true };
const menus = [
  [1, "settings", "设置", "/settings"],
  [2, "chat", "聊天", "/chat"],
  [3, "tasks", "任务", "/tasks"],
  [4, "capabilities", "能力", "/capabilities"],
  [5, "memories", "记忆", "/memory"],
].map(([id, code, name, path]) => ({ id, code, name, path, parent_id: null, sort_order: id, enabled: true }));
const steps=[], errors=[], unexpected=[];
let browser;
async function step(name, action) { await action(); steps.push(name); console.log(`PASS ${name}`); }
try {
  await server.listen();
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  const origin=`http://127.0.0.1:${address.port}`;
  browser=await chromium.launch({headless:true}); const page=await browser.newPage({viewport:{width:1440,height:1000},locale:"zh-CN"});
  page.setDefaultTimeout(12000); page.on("pageerror",e=>errors.push(e.message));
  const formula = page.getByRole("dialog", { name: "Credit 计算方式与用量说明", exact: true });
  const platformPrice = "输入 0.01 / 输出 0.02 Credits · 每 1M Tokens";
  const sampleCost = "1,000 输入 + 1,000 输出 tokens ≈ 0 Credits";
  const issuedEstimate = "1 Credits 约合 33,333 次同等对话";
  const configureChat = page.getByRole("button", { name: "配置聊天", exact: true });
  async function openFormula(trigger, model, ...texts) {
    await trigger.focus();
    await trigger.click();
    await formula.getByRole("heading", { name: `当前模型 ${model}`, exact: true }).waitFor();
    for (const text of texts) await formula.getByText(text, { exact: true }).waitFor();
  }
  async function dismissFormula(trigger) {
    await formula.locator(":focus").waitFor();
    await page.keyboard.press("Escape");
    await formula.waitFor({ state: "hidden" });
    await trigger.and(page.locator(":focus")).waitFor();
  }
  async function assertSingleLine(row, selectors) {
    const boxes = await row.evaluate((element, selectors) => selectors.map(selector => {
      const node = element.querySelector(selector);
      if (!node) throw new Error(`缺少单行元素 ${selector}`);
      const { left, right, top, height } = node.getBoundingClientRect();
      return { left, right, center: top + height / 2 };
    }), selectors);
    const centers = boxes.map(box => box.center);
    assert.ok(Math.max(...centers) - Math.min(...centers) <= 2, JSON.stringify(boxes));
    for (let index = 1; index < boxes.length; index += 1) {
      assert.ok(boxes[index - 1].right <= boxes[index].left + 1, JSON.stringify(boxes));
    }
  }
  async function assertChatStatus(status) {
    await configureChat.getByText(status, { exact: true }).waitFor();
    assert.equal(await configureChat.textContent(), `聊天${status}`);
    assert.equal(await configureChat.evaluate(button =>
      document.getElementById(button.getAttribute("aria-describedby"))?.textContent
    ), status);
    await assertSingleLine(configureChat, ["strong", ".model-track-status-pill", ".model-track-edit-arrow"]);
  }
  /**
   * @param {import("playwright").Locator} trigger
   * @param {string} price
   * @param {{hover?: boolean, note?: string | RegExp}} [options]
   */
  async function verifyFee(trigger, price, { hover = false, note } = {}) {
    assert.equal(await trigger.locator("xpath=ancestor::button").count(), 0);
    await trigger.locator("svg.lucide-circle-question-mark").waitFor();
    if (hover) await trigger.hover();
    else await trigger.click();
    const tooltip = page.getByRole("tooltip").filter({ has: page.getByText(price, { exact: true }) });
    await tooltip.waitFor();
    assert.doesNotMatch(await tooltip.textContent(), /1 Credit = \$1/);
    if (note) await tooltip.getByText(note).waitFor();
    if (hover) await page.mouse.move(0, 0);
    else await page.keyboard.press("Escape");
    await tooltip.waitFor({ state: "hidden" });
    if (!hover) await trigger.and(page.locator(":focus")).waitFor();
  }
  await page.route("**/*",async route=>{
    const req=route.request(), url=new URL(req.url());
    if(url.origin!==origin){unexpected.push(req.url());return route.abort();}
    if(url.pathname==="/t2-build-version.json") return route.fulfill({json:{component:"frontend",commit:"a".repeat(40)}});
    if(!url.pathname.startsWith("/api/")) return route.continue();
    const path=url.pathname.replace("/api",""); const body=req.postDataJSON(); state.calls.push(path);
    const ok = data => route.fulfill({ json: { code: 200, msg: "ok", data } });
    if(path==="/access/me") return ok({ role: userRole, permissions: [...basePermissions, ...state.extraPermissions], menus, group, platform_package:platformPackage });
    if(path==="/tasks/embedding/fixture-trace/memories") {
      state.traceReads++;
      return ok({recorded_items:2,unrecorded_items:0,identity_coverage:"complete",has_more:false,next_offset:null,
        items:["memories","diary"].map((area,index)=>({index,memory_id:index+1,vector_operation:"upsert",current_state:"current",before_status:"not_applicable",before:null,
          ...(state.extraPermissions.includes(`${area}.view`)
            ? {trace_status:"available",after:{title:`${area}标题`,content:`${area}私密正文`},locator:{destination:area==="diary"?"/diary":"/memory"}}
            : {trace_status:"unavailable",unavailable_reason:"permission_denied",after:null,locator:null})}))});
    }
    if(path==="/relationship/cognition" && req.method()==="GET")return ok({revision:1,sections:{user_model:[{id:"known",key:"known",summary:"合成了解"}],shared_history:[],relationship_model:[],role_adaptations:[]},private_hypotheses:[],audit:[]});
    if(path==="/memory/entry/1/provenance/memories")return ok({snapshot:"fixture",has_more:false,next_after_index:null,empty_reason:null,items:[state.extraPermissions.includes("diary.view")
      ? {source_index:1,status:"available",memory_type:"diary",title:"日记来源标题",excerpt:"日记来源摘录",content:"日记来源正文",occurred_at:null}
      : {source_index:1,status:"unavailable",reason:"permission_denied"}]});
    if(path==="/my/models") return ok({purposes:editablePurposes,readonly_purposes:readonlyPurposes,routes:state.personal,connections:state.connections,memory_retrieval_mode:state.recallMode,platform_package:platformPackage,group});
    if(path==="/my/models/memory-retrieval" && req.method()==="PUT") {
      assert.deepEqual(Object.keys(body), ["mode"]);
      assert.ok(["hybrid", "full_text", "semantic"].includes(body.mode));
      state.recallMode = body.mode;
      return ok({mode: state.recallMode});
    }
    if(path==="/personal-usage") return ok({cycle,group,platform_package:platformPackage,usage:totals,scope:"all_worlds",account_usage_status:"fresh",items:[],unattributed_calls:0});
    if(path==="/my/package-offers") return ok({items:offers});
    if(path==="/my/models/routes"){
      assert.deepEqual(body.routes.map(route => route.purpose).sort(), [...editablePurposes].sort());
      state.writes.push(body);
      state.personal=body.routes.filter(route => route.source !== "inherit");
      return ok({routes:state.personal});
    }
    if(path==="/my/models/connections"){
      if(req.method()==="POST"){assert.equal(body.api_key,"synthetic-private-key");state.connections.push({id:1,name:body.name,base_url:body.base_url,has_api_key:true,enabled:true,revision:1});return ok(state.connections[0]);}
      return ok({items:state.connections});
    }
    if(path.startsWith("/my/models/connections/") && (path.endsWith("/catalog") || path.endsWith("/catalog/sync"))) {
      return ok({connection_revision:1,state:"ready",models:[{id:"private-chat",provider:"synthetic"}],last_synced_at:"2026-10-25T10:00:00Z",last_error_code:null});
    }
    if(path==="/my/models/search-api")return ok({provider:"brave",has_api_key:true});
    if(path==="/runtime-version")return route.fulfill({json:{component:"backend",commit:"a".repeat(40)}});
    unexpected.push(`${req.method()} ${path}`); return route.fulfill({status:404,json:{code:404,msg:"fixture endpoint missing",data:null}});
  });
  await page.goto(origin);
  await step("普通用户默认跟随平台，管理入口隐藏", async () => {
    await assertChatStatus("跟随平台");
    assert.equal(await page.getByRole("button", { name: "网关连接", exact: true }).count(), 0);
    assert.equal(await page.getByLabel("模型名称", { exact: true }).count(), 0);
  });
  await step("三种记忆检索方式可保存，键盘帮助可关闭，模型卡等高", async () => {
    const heights = await page.locator(".personal-model-list > .model-track-deck .model-track-header")
      .evaluateAll(items => items.map(item => item.getBoundingClientRect().height));
    assert.ok(heights.length > 2 && Math.max(...heights) - Math.min(...heights) <= 1, `模型卡高度 ${heights}`);
    const help = page.getByRole("button", {name: "查看记忆检索方式说明", exact: true});
    const tooltip = page.getByRole("tooltip").filter({hasText: "仅语义检索"});
    await help.focus();
    await page.keyboard.press("Space");
    await tooltip.waitFor();
    await page.keyboard.press("Escape");
    await tooltip.waitFor({state: "hidden"});
    await help.and(page.locator(":focus")).waitFor();

    const select = page.getByRole("combobox", {name: "记忆检索", exact: true});
    const save = page.getByRole("button", {name: "保存检索方式", exact: true});
    for (const [label, mode] of [
      ["仅全文检索", "full_text"], ["仅语义检索", "semantic"], ["混合检索（语义 + 全文）", "hybrid"],
    ]) {
      await select.click();
      await page.getByRole("option", {name: label, exact: true}).click();
      const response = page.waitForResponse(res => res.url().endsWith("/my/models/memory-retrieval"));
      await save.click();
      assert.ok((await response).ok());
      assert.equal(state.recallMode, mode);
    }
  });
  await step("个人模型行、平台目录与单用途配置展示对应的单价", async () => {
    await assertChatStatus("跟随平台");
    const expand = page.getByRole("button", { name: "展开聊天子用途", exact: true });
    const vision = page.getByRole("button", { name: "配置视觉", exact: true });
    await vision.waitFor({ state: "hidden" });
    await expand.click();
    await vision.getByText(visionModel, { exact: true }).waitFor();
    const visionRow = vision.locator("..");
    const visionFee = visionRow.getByRole("button", { name: "查看视觉模型费用", exact: true });
    await assertSingleLine(visionRow, ["strong", ".model-track-child-model", ".t2-help-trigger"]);
    assert.equal(await visionRow.getByText("每次 0.05 Credits", { exact: true }).count(), 0);
    await vision.focus();
    await page.keyboard.press("Tab");
    await visionFee.and(page.locator(":focus")).waitFor();
    await page.getByRole("tooltip").getByText("每次 0.05 Credits", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("tooltip").waitFor({ state: "hidden" });
    await visionFee.and(page.locator(":focus")).waitFor();
    await vision.focus();
    await verifyFee(visionFee, "每次 0.05 Credits", { hover: true });

    const imageRow = page.getByRole("button", { name: "配置图像生成", exact: true }).locator("..");
    await imageRow.getByText("platform-image", { exact: true }).waitFor();
    await assertSingleLine(imageRow, ["strong", ".model-track-single-model", ".t2-help-trigger"]);
    await verifyFee(imageRow.getByRole("button", { name: "查看图像生成模型费用", exact: true }), "每次 25 Credits");
    const readonly = page.getByRole("region", { name: "平台内置模型" });
    const rerank = readonly.locator('[data-readonly="true"]').filter({ hasText: "platform-rerank" });
    await rerank.waitFor();
    await assertSingleLine(rerank, ["strong", ".model-track-single-model", ".t2-help-trigger"]);
    await verifyFee(rerank.getByRole("button", { name: "查看重排模型费用", exact: true }),
      "输入 0.05 / 输出 0 Credits · 每 1M Tokens");

    await page.setViewportSize({ width: 320, height: 600 });
    await assertChatStatus("跟随平台");
    await assertSingleLine(visionRow, ["strong", ".model-track-child-model", ".t2-help-trigger"]);
    await assertSingleLine(imageRow, ["strong", ".model-track-single-model", ".t2-help-trigger"]);
    await assertSingleLine(rerank, ["strong", ".model-track-single-model", ".t2-help-trigger"]);
    assert.equal(await visionRow.locator(".model-track-child-model").evaluate(model =>
      getComputedStyle(model).textOverflow === "ellipsis" && model.scrollWidth > model.clientWidth
    ), true);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole("button", { name: "收起聊天子用途", exact: true }).click();
    await vision.waitFor({ state: "hidden" });
    const overview = page.getByRole("button", { name: "计费说明", exact: true });
    await openFormula(overview, "platform-chat", "每 1M Tokens 单价",
      "20 Credits 约合 666,666 次同等对话");
    assert.doesNotMatch(await formula.innerText(), /1 Credit = \$1/);
    await dismissFormula(overview);
    await page.getByRole("button", { name: "查看平台模型", exact: true }).click();
    const catalog = page.getByRole("dialog", { name: "当前平台模型", exact: true });
    await catalog.getByText("1 项与默认不同", { exact: true }).waitFor();
    await verifyFee(catalog.getByRole("button", { name: "查看聊天模型费用", exact: true }), platformPrice);
    await catalog.getByText("搜索引擎 API", { exact: true }).waitFor();
    await catalog.getByRole("button", { name: "展开平台聊天子用途", exact: true }).click();
    await catalog.getByText(visionModel, { exact: true }).waitFor();
    await verifyFee(catalog.getByRole("button", { name: "查看视觉模型费用", exact: true }),
      "每次 0.05 Credits", { note: "来源：套餐单独配置" });
    await catalog.getByRole("button", { name: "关闭", exact: true }).click();
    await catalog.waitFor({ state: "hidden" });
    await configureChat.click();
    const editor = page.getByRole("dialog", { name: "配置聊天", exact: true });
    await editor.getByText(platformPrice, { exact: true }).waitFor();
    const trigger = editor.getByRole("button", { name: "查看聊天模型 Credit 计算方式", exact: true });
    await openFormula(trigger, "platform-chat", sampleCost);
    assert.equal(await formula.getByText(/当前模型 platform-image/).count(), 0);
    await dismissFormula(trigger);
    await editor.getByRole("button", { name: "取消", exact: true }).click();
    await editor.waitFor({ state: "hidden" });
  });
  const packageDialog = page.getByRole("dialog", { name: "套餐详情", exact: true });
  const creatorTrigger = packageDialog.getByRole("button", { name: "查看 创作套餐 Credit 计算方式", exact: true });
  const viewPackages = page.getByRole("button", { name: "查看套餐", exact: true });
  const closePackages = packageDialog.getByRole("button", { name: "关闭", exact: true });
  await step("用量与套餐计算说明使用对应的已发放额度与配置额度", async () => {
    await page.getByRole("button", { name: "用量与套餐", exact: true }).click();
    const overview = page.getByRole("region", { name: "用量与套餐", exact: true }).locator(".credit-account-overview");
    await overview.getByText("可用 credits", { exact: true }).waitFor();
    assert.doesNotMatch(await overview.innerText(), /token/i);
    for (const name of ["查看 Credit 计算方式", "查看本周期额度计算说明"]) {
      const trigger = overview.getByRole("button", { name, exact: true });
      await openFormula(trigger, "platform-chat", "本周期已发放额度", issuedEstimate,
        "当前模型 platform-image（按次服务）：每次 25 Credits");
      await formula.getByText("1 Credit = $1，套餐额度与每次消耗均按美元价格直接结算。", { exact: true }).waitFor();
      await dismissFormula(trigger);
    }
    await viewPackages.click();
    const current = packageDialog.getByRole("button", { name: "查看当前权益 Credit 计算方式", exact: true });
    await openFormula(current, "platform-chat", "该套餐每周期配置额度", "20 Credits 约合 666,666 次同等对话");
    await dismissFormula(current);
    const creator = packageDialog.getByRole("article").filter({ has: page.getByRole("heading", { name: "创作套餐", exact: true }) });
    for (const text of ["1 项与默认不同", "creator-chat", "creator-image", "搜索引擎 API"]) {
      await creator.getByText(text, { exact: true }).waitFor();
    }
    assert.equal(await creator.getByText("creator-vision", { exact: true }).count(), 0);
    await creator.getByRole("button", { name: "展开聊天子用途", exact: true }).click();
    await creator.getByText("creator-vision", { exact: true }).waitFor();
    const childTrigger = creator.getByRole("button", { name: "查看 创作套餐 · 视觉 模型费用", exact: true });
    await verifyFee(childTrigger, "每次 1 Credits", { note: "套餐单独配置" });
    await verifyFee(creator.getByRole("button", { name: "查看 创作套餐 · 日记 模型费用", exact: true }),
      "输入 0.03 / 输出 0.07 Credits · 每 1M Tokens");
    await openFormula(creatorTrigger, "creator-chat", sampleCost,
      "3 Credits 约合 30,000 次同等对话", "当前模型 creator-image（按次服务）：每次 7 Credits");
    await dismissFormula(creatorTrigger);
    const imageTrigger = packageDialog.getByRole("button", { name: "查看 图像套餐 Credit 计算方式", exact: true });
    await openFormula(imageTrigger, "image-only", "每次 13 Credits", "130 Credits 约可使用 10 次");
    await dismissFormula(imageTrigger);
    await closePackages.click();
    await packageDialog.waitFor({ state: "hidden" });
  });
  await step("320px 与 390px 的套餐和计算说明弹窗无水平溢出", async () => {
    async function assertFits(dialog, width) {
      const dimensions = await dialog.evaluate(element => {
        const { left, right } = element.getBoundingClientRect();
        const content = element.querySelector(".theme-dialog-content");
        return { left, right, overflow: Math.max(element.scrollWidth - element.clientWidth, content.scrollWidth - content.clientWidth) };
      });
      assert.ok(dimensions.left >= -1 && dimensions.right <= width + 1 && dimensions.overflow <= 1,
        JSON.stringify({ width, ...dimensions }));
    }
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await viewPackages.click();
      await creatorTrigger.waitFor();
      await assertFits(packageDialog, width);
      await openFormula(creatorTrigger, "creator-chat", "每 1M Tokens 单价");
      await assertFits(formula, width);
      await dismissFormula(creatorTrigger);
      await closePackages.click();
      await packageDialog.waitFor({ state: "hidden" });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(() => window.accessSettingsFixture.go('/settings?tab=models'));
    await assertChatStatus("跟随平台");
  });
  await step("切回原模型来源不产生未保存误报",async()=>{
    await page.getByRole("button",{name:"配置聊天",exact:true}).click();await page.getByRole("radio",{name:"自定义",exact:true}).click();await page.getByRole("radio",{name:"平台模型",exact:true}).click();assert.equal(await page.getByRole('button',{name:'保存用途配置',exact:true}).isDisabled(),true);await page.getByRole('dialog').getByRole('button',{name:'取消',exact:true}).click();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await page.evaluate(()=>window.accessSettingsFixture.go('/profile'));await page.getByText("暂无访问权限",{exact:true}).waitFor();assert.equal(await page.getByRole("dialog").count(),0);
    await page.evaluate(()=>window.accessSettingsFixture.go('/settings?tab=models'));await assertChatStatus("跟随平台");
  });
  await step("自定义连接不丢用途草稿，保存只发引用",async()=>{
    await page.getByRole("button",{name:"配置聊天",exact:true}).click();await page.getByRole("radio",{name:"自定义",exact:true}).click();await page.getByRole("button",{name:"添加连接",exact:true}).click();const dialog=page.getByRole("dialog",{name:'添加连接',exact:true});
    await dialog.getByLabel("名称",{exact:true}).fill("我的测试连接");await dialog.getByLabel("API 基础地址").fill("https://models.example/v1");await dialog.getByLabel("API Key").fill("synthetic-private-key");await dialog.getByRole("button",{name:"保存连接",exact:true}).click();await dialog.waitFor({state:"hidden"});
    assert.equal(await page.getByRole("radio",{name:"自定义",exact:true}).getAttribute("aria-checked"),"true");
    const editor = page.getByRole("dialog", { name: "配置聊天", exact: true });
    await editor.getByRole("combobox",{name:"模型连接"}).click();await page.getByRole("option",{name:"我的测试连接",exact:true}).click();
    const model = editor.getByLabel("模型名称",{exact:true});
    await model.fill("private-chat");
    const fallback = editor.getByRole("switch", { name: "异常时使用平台模型", exact: true });
    await fallback.click();
    const trigger = editor.getByRole("button", { name: "查看备用平台模型 Credit 计算方式", exact: true });
    await openFormula(trigger, "platform-chat", sampleCost);
    await dismissFormula(trigger);
    assert.equal(await editor.isVisible(), true);
    assert.equal(await model.inputValue(), "private-chat");
    assert.equal(await fallback.getAttribute("aria-checked"), "true");
    await editor.getByRole("button",{name:"保存用途配置",exact:true}).click();await editor.waitFor({state:"hidden"});
    await assertChatStatus("自定义");
    assert.equal(state.writes.at(-1).routes.find(r=>r.purpose==='chat').connection_id,1);assert.ok(!JSON.stringify(state.writes).includes("synthetic-private-key"));assert.ok(!await page.evaluate(()=>JSON.stringify(localStorage).includes("synthetic-private-key")));
  });
  await step("付费回退差异显示自定义，保存父用途提示并恢复子项继承，意图可调且平台用途只读", async () => {
    const expand = page.getByRole("button", { name: "展开聊天子用途", exact: true });
    const collapse = page.getByRole("button", { name: "收起聊天子用途", exact: true });
    const vision = page.getByRole("button", { name: "配置视觉", exact: true });
    const visionFee = vision.locator("..").getByRole("button", { name: "查看视觉模型费用", exact: true });
    await expand.click();
    await vision.getByText("private-chat", { exact: true }).waitFor();
    await verifyFee(visionFee, "不扣平台 Credits · 备用转平台时按平台单价计费", { note: /可备用/ });
    await vision.click();
    let editor = page.getByRole("dialog", { name: "配置视觉", exact: true });
    await editor.getByRole("radio", { name: "自定义", exact: true }).click();
    await editor.getByRole("combobox", { name: "模型连接" }).click();
    await page.getByRole("option", { name: "我的测试连接", exact: true }).click();
    await editor.getByLabel("模型名称", { exact: true }).fill("private-chat");
    assert.equal(await editor.getByRole("switch", { name: "异常时使用平台模型" }).getAttribute("aria-checked"), "false");
    await editor.getByRole("button", { name: "保存用途配置", exact: true }).click();
    await editor.waitFor({ state: "hidden" });
    await verifyFee(visionFee, "不扣平台 Credits");
    await collapse.click();
    await vision.waitFor({ state: "hidden" });
    await assertChatStatus("自定义");
    const savedChild = state.writes.at(-1).routes.find(route => route.purpose === "vision");
    assert.equal(savedChild.model_name, "private-chat");
    assert.equal(savedChild.fallback_to_platform, false);

    await configureChat.click();
    editor = page.getByRole("dialog", { name: "配置聊天", exact: true });
    await editor.getByRole("note").filter({ hasText: /重置已单独指定的 1 项子用途（视觉）/ }).waitFor();
    await editor.getByLabel("模型名称", { exact: true }).fill("private-chat-v2");
    await editor.getByRole("button", { name: "保存用途配置", exact: true }).click();
    await editor.waitFor({ state: "hidden" });
    assert.equal(state.writes.at(-1).routes.find(route => route.purpose === "vision").source, "inherit");
    await expand.click();
    await vision.getByText("private-chat-v2", { exact: true }).waitFor();

    const intent = page.getByRole("button", { name: "配置意图识别", exact: true });
    await intent.click();
    editor = page.getByRole("dialog", { name: "配置意图识别", exact: true });
    await editor.getByRole("radio", { name: "自定义", exact: true }).click();
    await editor.getByRole("combobox", { name: "模型连接" }).click();
    await page.getByRole("option", { name: "我的测试连接", exact: true }).click();
    await editor.getByLabel("模型名称", { exact: true }).fill("private-intent");
    await editor.getByRole("button", { name: "保存用途配置", exact: true }).click();
    await intent.getByText("private-intent", { exact: true }).waitFor();
    assert.equal(state.writes.at(-1).routes.find(route => route.purpose === "intent").model_name, "private-intent");
    const readonly = page.getByRole("region", { name: "平台内置模型" });
    for (const [label, model] of [["网页搜索", "搜索引擎 API"], ["重排", "platform-rerank"], ["向量", "platform-embedding"]]) {
      const row = readonly.locator('[data-readonly="true"]').filter({ has: page.getByText(label, { exact: true }) });
      await row.getByText(model, { exact: true }).waitFor();
      await row.getByText("只读", { exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: `配置${label}`, exact: true }).count(), 0);
    }
  });
  await step("聊天已跟随平台时仍可一键恢复自定义视觉用途", async () => {
    await configureChat.click();
    let editor = page.getByRole("dialog", { name: "配置聊天", exact: true });
    await editor.getByRole("radio", { name: "平台模型", exact: true }).click();
    await editor.getByRole("button", { name: "保存用途配置", exact: true }).click();
    await editor.waitFor({ state: "hidden" });
    await assertChatStatus("跟随平台");

    const vision = page.getByRole("button", { name: "配置视觉", exact: true });
    await vision.getByText(visionModel, { exact: true }).waitFor();
    await vision.click();
    editor = page.getByRole("dialog", { name: "配置视觉", exact: true });
    await editor.getByRole("radio", { name: "自定义", exact: true }).click();
    await editor.getByRole("combobox", { name: "模型连接" }).click();
    await page.getByRole("option", { name: "我的测试连接", exact: true }).click();
    await editor.getByLabel("模型名称", { exact: true }).fill("private-vision");
    await editor.getByRole("button", { name: "保存用途配置", exact: true }).click();
    await editor.waitFor({ state: "hidden" });
    await vision.getByText("private-vision", { exact: true }).waitFor();
    await assertChatStatus("自定义");
    const source = purpose => state.writes.at(-1).routes.find(route => route.purpose === purpose).source;
    assert.equal(source("chat"), "platform");
    assert.equal(source("vision"), "custom");

    await configureChat.click();
    editor = page.getByRole("dialog", { name: "配置聊天", exact: true });
    assert.equal(await editor.getByRole("radio", { name: "平台模型", exact: true }).getAttribute("aria-checked"), "true");
    await editor.getByRole("note").filter({ hasText: /重置已单独指定的 1 项子用途（视觉）/ }).waitFor();
    const save = editor.getByRole("button", { name: "保存用途配置", exact: true });
    assert.equal(await save.isEnabled(), true);
    await save.click();
    await editor.waitFor({ state: "hidden" });
    assert.equal(source("chat"), "platform");
    assert.equal(source("vision"), "inherit");
    assert.equal(state.writes.at(-1).routes.find(route => route.purpose === "intent").model_name, "private-intent");
    await assertChatStatus("跟随平台");
    await vision.getByText(visionModel, { exact: true }).waitFor();
  });
  await step("任务混合记录撤销日记权限后清除旧正文，记忆仍可阅读",async()=>{
    state.extraPermissions=["tasks.view","memories.view","diary.view"];
    await page.evaluate(()=>window.dispatchEvent(new Event('t2:access-denied')));
    await page.evaluate(()=>window.accessSettingsFixture.go('/tasks'));await page.getByRole("button",{name:"查看处理记录"}).click();
    await page.getByText("diary私密正文",{exact:true}).waitFor();
    state.extraPermissions=["tasks.view","memories.view"];
    await page.evaluate(()=>window.dispatchEvent(new Event('t2:access-denied')));
    await page.getByText("无查看权限",{exact:true}).waitFor();
    assert.equal(await page.getByText("diary私密正文",{exact:true}).count(),0);
    await page.getByText("memories私密正文",{exact:true}).waitFor();assert.equal(state.traceReads,2);
    await page.screenshot({path:resolve(out,"mixed-record-permission-mobile.png")});
  });
  await step("关系更正确认在撤权后关闭，不能继续提交",async()=>{
    state.extraPermissions=["capabilities.view","capabilities.manage"];
    await page.evaluate(()=>window.dispatchEvent(new Event('t2:access-denied')));
    await page.evaluate(()=>window.accessSettingsFixture.go('/capabilities'));await page.getByRole("button",{name:"更正",exact:true}).click();
    await page.getByRole("dialog").waitFor();
    state.extraPermissions=["capabilities.view"];
    await page.evaluate(()=>window.dispatchEvent(new Event('t2:access-denied')));
    await page.getByRole("dialog").waitFor({state:"hidden"});
    assert.equal(await page.getByRole("button",{name:"更正",exact:true}).isDisabled(),true);
    assert.ok(!state.calls.some(path=>path.startsWith('/relationship/cognition/')));
  });
  await step("能力页呈现当前套餐模型和本周期已发放额度", async () => {
    await page.evaluate(() => window.accessSettingsFixture.go('/capabilities?panel=usage'));
    const capability = page.getByRole("region", { name: "能力用量", exact: true });
    const trigger = capability.getByRole("button", { name: "Credit 计算方式", exact: true });
    await openFormula(trigger, "platform-chat", "本周期已发放额度", issuedEstimate);
    await dismissFormula(trigger);
  });
  await step("记忆来源随类型权限变化清除旧摘录与正文",async()=>{
    state.extraPermissions=["memories.view","diary.view"];
    await page.evaluate(()=>window.dispatchEvent(new Event('t2:access-denied')));
    await page.evaluate(()=>window.accessSettingsFixture.go('/memory'));await page.getByText("日记来源摘录",{exact:true}).waitFor();
    state.extraPermissions=["memories.view"];
    await page.evaluate(()=>window.dispatchEvent(new Event('t2:access-denied')));
    await page.getByText("无查看权限",{exact:true}).waitFor();
    assert.equal(await page.getByText("日记来源标题",{exact:true}).count(),0);
    assert.equal(await page.getByText("日记来源摘录",{exact:true}).count(),0);
    assert.equal(await page.getByText("日记来源正文",{exact:true}).count(),0);
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(()=>window.accessSettingsFixture.go('/settings?tab=appearance'));
  await page.getByRole("radio",{name:"浅色",exact:true}).waitFor();
  await page.screenshot({path:resolve(out,"appearance-desktop.png")});
  await step("手机系统通知权限切换后重读真实开关", () => checkAndroidPermissionChanges(page));
  assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
  writeFileSync(resolve(out,"report.json"),JSON.stringify({steps,errors,unexpected},null,2));
} catch(error){writeFileSync(resolve(out,"failure.json"),JSON.stringify({message:error.message,steps,errors,unexpected},null,2));throw error;}
finally{await browser?.close();await server.close();}
