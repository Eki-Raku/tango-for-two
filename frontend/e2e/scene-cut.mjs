// 真实转场组件 + 可控路由/数据状态，不连接业务后端。
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import ts from 'typescript';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = process.env.T2_MOTION_OUTPUT || '/tmp/t2-scene-cut';
await mkdir(out, { recursive: true });
const entry = '\0scene-cut-fixture.tsx';
const source = `
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {createMemoryRouter,RouterProvider,Outlet,useLocation,useBlocker} from 'react-router';
import {SceneCutProvider,SceneContent,SceneReady,useSceneCut,useSceneCutBlocker} from '~/components/transition/SceneCut';
import WorkshopProgressBar from '~/features/role-workshop/WorkshopProgressBar';
import '~/styles/t2/scene-cut.css';
import '~/styles/t2/tokens.css';
let scopeSetter, stateSetter, hiddenSetter, dirtySetter;
const requested=[];
function Page(){
 const path=useLocation().pathname; const [state,setState]=useState('pending'),[hidden,setHidden]=useState(false),[dirty,setDirty]=useState(false);
 stateSetter=setState;hiddenSetter=setHidden;dirtySetter=setDirty;
 const blocker=useBlocker(dirty);useSceneCutBlocker(blocker.state);
 return <main><SceneReady state={state}/><section hidden={hidden}><SceneReady state="pending"/></section><h1>{path}</h1><p>{state}</p>
 {blocker.state==='blocked'&&<aside role="dialog"><button onClick={()=>blocker.reset()}>取消</button><button onClick={()=>blocker.proceed()}>离开</button></aside>}</main>;
}
function Nav(){const {cutTo}=useSceneCut();window.cut=cutTo;return null;}
function Layout(){const [scope,setScope]=useState('account-1/role-1'),[step,setStep]=useState(3);scopeSetter=setScope;
return <SceneCutProvider scope={scope}><Nav/><WorkshopProgressBar currentStage={step} onDotClick={setStep}/><SceneContent><Outlet/></SceneContent></SceneCutProvider>}
const router=createMemoryRouter([{element:<Layout/>,children:['chat','schedule','settings','roles','tasks'].map(path=>({path:'/'+path,loader:async()=>{requested.push(path);if(path==='roles')await new Promise(r=>window.releaseCode=r);if(path==='tasks')throw new Error('合成路由失败');return null},element:<Page/>,errorElement:<main><SceneReady state="error"/><h1>路由错误</h1></main>}))}],{initialEntries:['/chat']});
window.sceneCutFixture={router,requested,state:s=>stateSetter(s),hidden:b=>hiddenSetter(b),scope:s=>scopeSetter(s),dirty:b=>dirtySetter(b)};
createRoot(document.getElementById('root')).render(<RouterProvider router={router}/>);
`;
const server = await createServer({ root, configFile: false, envDir: false, appType: 'custom', cacheDir: resolve(out, 'vite-cache'),
  resolve: { alias: { '~': resolve(root, 'app') }, dedupe: ['react', 'react-dom'] },
  optimizeDeps: { entries: [], include: ['react','react-dom','react-dom/client','react/jsx-runtime','react/jsx-dev-runtime','react-router','lucide-react','@radix-ui/react-slot','class-variance-authority','clsx','tailwind-merge'] },
  plugins: [{name:'scene-cut-fixture',resolveId:id=>id===entry?id:null,
    load:id=>id===entry?ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX}}).outputText:null,
    configureServer(vite){vite.middlewares.use((req,res,next)=>{if(req.url!=='/')return next();res.setHeader('Content-Type','text/html');res.end('<!doctype html><html><meta charset="utf-8"><link rel="icon" href="data:,"><style>body{margin:24px;background:var(--t2-paper);color:var(--t2-ink)}.scene-content{height:600px}</style><div id="root"></div><script type="module" src="/@id/__x00__scene-cut-fixture.tsx"></script></html>')})}}],
  server: {host:'127.0.0.1',port:0},
});
await server.listen();
const browser=await chromium.launch({headless:true}),page=await browser.newPage({viewport:{width:1000,height:800},recordVideo:{dir:out,size:{width:1000,height:800}}}),errors=[],checks=[],timings=[];
page.on('pageerror',e=>errors.push(e.message));
const settle=()=>page.locator('.t2-shutter:not([hidden])').waitFor({state:'hidden'});
const change=(fn,arg)=>page.evaluate(([fn,arg])=>window.sceneCutFixture[fn](arg),[fn,arg]);
const cut=path=>page.evaluate(path=>window.cut(path),path);
try{
 await page.goto(server.resolvedUrls.local[0]);await page.getByRole('heading',{name:'/chat',exact:true}).waitFor();await settle();
 await page.evaluate(()=>{
  const overlay=document.querySelector('.t2-shutter');
  if (!(overlay instanceof HTMLElement)) throw new Error("找不到场景转场遮罩");
  let started;
  window.shutterDurations=[];
  new MutationObserver(()=>{
   if(!overlay.hidden&&started===undefined)started=performance.now();
   else if(overlay.hidden&&started!==undefined){window.shutterDurations.push(performance.now()-started);started=undefined;}
  }).observe(overlay,{attributes:true,attributeFilter:['hidden']});
 });
 await change('hidden',true);await change('state','ready');
 await cut('/schedule');await page.waitForTimeout(80);await cut('/chat');await settle();assert.deepEqual(await page.evaluate(()=>window.sceneCutFixture.requested),['chat']);checks.push('合罩中返回当前页取消旧导航');
 await cut('/schedule');await page.waitForTimeout(100);assert.deepEqual(await page.evaluate(()=>window.sceneCutFixture.requested),['chat']);
 await page.getByRole('heading',{name:'/schedule',exact:true}).waitFor();await settle();timings.push({entry:'普通导航',ms:await page.evaluate(()=>window.shutterDurations.at(-1))});assert.ok(timings.at(-1).ms>=1000,'缓存命中也要保留至少 1 秒开合');checks.push('合拢后才启动路由；缓存 ready 完整开合至少 1 秒；隐藏 pending 不阻塞');
 await change('state','pending');await cut('/settings');await page.getByRole('heading',{name:'/settings',exact:true}).waitFor();
 await change('scope','account-2/role-2');await page.waitForTimeout(150);assert.equal(await page.locator('.t2-shutter:not([hidden])').isVisible(),true);
 await change('state','empty');await settle();checks.push('账号角色范围变化后仍等待当前 pending；empty 可展开');
 await change('state','pending');await cut('/schedule');await page.getByRole('heading',{name:'/schedule',exact:true}).waitFor();
 await cut('/chat');await page.getByRole('heading',{name:'/chat',exact:true}).waitFor();await change('state','error');await settle();
 assert.equal(await page.getByRole('heading',{name:'/chat',exact:true}).isVisible(),true);checks.push('连续导航以最新目标为准；error 可展开');
 await change('state','ready');await cut('/roles');await page.locator('.scene-route-shell').waitFor();await settle();
 assert.equal(await page.locator('.scene-content-body').evaluate(el=>getComputedStyle(el).visibility),'hidden');
 await page.evaluate(()=>window.releaseCode());await page.getByRole('heading',{name:'/roles',exact:true}).waitFor();await page.locator('.scene-route-shell').waitFor({state:'hidden'});
 await cut('/chat');await page.getByRole('heading',{name:'/chat',exact:true}).waitFor();await settle();assert.equal(await page.locator('.scene-route-shell').count(),0);checks.push('路由代码超时显示壳，目标提交后清理；后续导航不露旧页');
 await cut('/tasks');await page.getByRole('heading',{name:'路由错误'}).waitFor();await settle();checks.push('路由失败稳定展开');
 await page.evaluate(()=>window.sceneCutFixture.router.navigate(-1));await page.getByRole('heading',{name:'/chat',exact:true}).waitFor();await change('hidden',true);await change('state','ready');await settle();timings.push({entry:'历史返回',ms:await page.evaluate(()=>window.shutterDurations.at(-1))});assert.ok(timings.at(-1).ms>=1000,'历史返回也要保留至少 1 秒转场');
 await change('dirty',true);await cut('/settings');await page.getByRole('dialog').waitFor();await settle();await page.getByRole('button',{name:'取消',exact:true}).click();await settle();
 assert.equal(await page.getByRole('heading',{name:'/chat',exact:true}).isVisible(),true);await change('dirty',false);checks.push('历史返回不追加记录；未保存取消恢复');
 const steps=page.getByRole('navigation',{name:'角色工坊进度'});
 await steps.getByRole('button',{name:'角色设定'}).click();
 assert.equal(await steps.getByRole('button',{name:'角色设定'}).getAttribute('aria-current'),'step');
 assert.equal(await steps.getByRole('button',{name:'初始记忆'}).isDisabled(),true);
 await steps.getByRole('button',{name:'基本信息'}).click();
 assert.equal(await steps.getByRole('button',{name:'基本信息'}).getAttribute('aria-current'),'step');
 assert.equal(await steps.getByRole('button',{name:'初始记忆'}).isDisabled(),true);checks.push('工坊可返回已完成步骤，未完成步骤保持禁用');
 await page.emulateMedia({reducedMotion:'reduce'});await cut('/settings');await page.getByRole('heading',{name:'/settings',exact:true}).waitFor();await settle();
 assert.equal(await page.locator('.t2-shutter').evaluate(el=>el.getAnimations({subtree:true}).length),0);checks.push('减少动态效果无开合动画');
 assert.deepEqual(errors,[]);
}finally{await writeFile(resolve(out,'result.json'),JSON.stringify({checks,errors,timings},null,2));console.log({checks,errors,timings});await browser.close();await server.close();}
