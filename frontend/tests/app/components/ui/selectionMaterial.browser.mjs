// Real React/Chromium component regression; isolated state is not business acceptance.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright";
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const entry = "\0selection-controls-fixture";
const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {T2Tabs} from '/app/components/ui/t2-tabs.tsx';
import {T2Switch} from '/app/components/ui/t2-switch.tsx';
import {RadioCardGroup} from '/app/components/ui/radio-card-group.tsx';
import '/app/styles/t2/controls.css';
const h=React.createElement;
function App(){
 const [tab,setTab]=React.useState(location.hash.slice(1)||'a');
 const [radio,setRadio]=React.useState('a');
 const [checked,setChecked]=React.useState(false);
 React.useEffect(()=>{ const sync=()=>setTab(location.hash.slice(1)||'a'); addEventListener('popstate',sync); window.externalTab=sync; return()=>removeEventListener('popstate',sync); },[]);
 const choose=value=>{if(value!==tab){history.pushState(null,'','#'+value);setTab(value);}};
 return h(React.Fragment,null,
 h(T2Tabs,{'aria-label':'Tabs',value:tab,onValueChange:choose,options:[{value:'a',label:'Alpha'},{value:'b',label:'Beta',badge:3},{value:'disabled',label:'Disabled',disabled:true},{value:'c',label:'Gamma'}]}),
 h(RadioCardGroup,{legend:'Radios',name:'choices',value:radio,onChange:setRadio,choices:[{value:'a',label:'Basic',detail:'Basic detail'},{value:'b',label:'Rich',detail:'Rich detail'}]}),
 h(T2Switch,{'aria-label':'Switch',checked,onCheckedChange:setChecked}),
 h(T2Switch,{'aria-label':'Prevented',checked:false,onClick:e=>e.preventDefault(),onCheckedChange:()=>{throw Error('cancelled click changed value')}}),
 h(T2Switch,{'aria-label':'Disabled switch',checked:true,disabled:true}));
}
createRoot(document.getElementById('root')).render(h(App));
`;
const html = `<!doctype html><html><head><style>
:root{--t2-panel:#fffdf8;--t2-paper:#f7f5ef;--t2-ink:#2c2b27;--t2-ink-2:#706a60;--t2-line:#d4cdbf;--t2-line-strong:#beb4a4;--t2-accent:#9c4b31;--t2-accent-soft:#f2dfd1;--t2-on-accent-soft:#843d28;--t2-focus:#9c4b31}
*{box-sizing:border-box}body{padding:24px;font:15px sans-serif}fieldset{display:flex;gap:12px;margin:24px 0;border:0}label{width:260px;height:120px;padding:18px}label input{position:absolute;opacity:0;width:1px;height:1px}
</style></head><body><div id="root"></div><script type="module" src="/selection-entry.js"></script></body></html>`;
const bg = host => host.evaluate(el => getComputedStyle(el).backgroundColor);
const waitBg = async (page, host, expected) => page.waitForFunction(
  ([el, exp]) => getComputedStyle(el).backgroundColor === exp,
  [await host.elementHandle(), expected],
);
test('public selection controls keep native semantics, CSS state surfaces and stable hit areas coherent', {timeout:30000}, async () => {
 const server=await createServer({configFile:false,envDir:false,root,logLevel:'silent',cacheDir:'node_modules/.vite/selection-controls',resolve:{dedupe:['react','react-dom'],alias:{'~':root+'/app'}},server:{host:'127.0.0.1',port:0},plugins:[{name:'selection-fixture',resolveId:id=>id==='/selection-entry.js'?entry:undefined,load:id=>id===entry?fixture:undefined,configureServer(vite){vite.middlewares.use('/selection-fixture',(_req,res)=>{res.setHeader('Content-Type','text/html');res.end(html);});}}]});
 let browser;
 try{
  await server.listen();browser=await chromium.launch({headless:true});
  const page=await browser.newPage();page.setDefaultTimeout(5000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(server.resolvedUrls.local[0]+'selection-fixture#a');
  const a=page.getByRole('tab',{name:'Alpha'}),b=page.getByRole('tab',{name:'Beta'}),c=page.getByRole('tab',{name:'Gamma'});
  await a.waitFor();
  assert.equal(await page.locator('.t2-selection-paint, .t2-selection-material').count(), 0);
  const selectedBg = await bg(a);
  const unselectedBg = await bg(b);
  assert.notEqual(selectedBg, unselectedBg);
  const bounds=await b.boundingBox();await b.click({position:{x:12,y:15}});
  assert.equal(await b.getAttribute('aria-selected'),'true');assert.deepEqual(await b.boundingBox(),bounds);
  await waitBg(page, b, selectedBg); await waitBg(page, a, unselectedBg);
  await page.goBack();assert.equal(await a.getAttribute('aria-selected'),'true');await waitBg(page, a, selectedBg); await waitBg(page, b, unselectedBg);
  await page.goForward();await waitBg(page, b, selectedBg);
  await page.evaluate(()=>{history.replaceState(null,'','#c');window.externalTab();});await waitBg(page, c, selectedBg); await waitBg(page, b, unselectedBg);
  await c.focus();await page.keyboard.press('ArrowLeft');assert.equal(await b.getAttribute('aria-selected'),'true');await page.keyboard.press('Home');assert.equal(await a.getAttribute('aria-selected'),'true');
  const rich=page.getByRole('radio',{name:/Rich/}),card=rich.locator('..');
  assert.equal(await bg(card), unselectedBg);
  await card.click({position:{x:20,y:30}});assert.equal(await rich.isChecked(),true);assert.equal(await card.getAttribute('data-checked'),'true');
  await waitBg(page, card, selectedBg);
  await rich.focus();await page.keyboard.press('ArrowLeft');assert.equal(await page.getByRole('radio',{name:/Basic/}).isChecked(),true);
  const sw=page.getByRole('switch',{name:'Switch',exact:true});const swBox=await sw.boundingBox();await sw.click();assert.equal(await sw.getAttribute('aria-checked'),'true');
  await waitBg(page, sw.locator('.t2-switch-track'), selectedBg);
  assert.deepEqual(await sw.boundingBox(),swBox);
  const centered=await sw.evaluate(el=>{const a=el.getBoundingClientRect(),b=el.querySelector('.t2-switch-thumb').getBoundingClientRect();return Math.abs(a.y+a.height/2-b.y-b.height/2)<.1;});assert(centered);
  await page.getByRole('switch',{name:'Prevented'}).click();assert.equal(await page.getByRole('switch',{name:'Prevented'}).getAttribute('aria-checked'),'false');assert(await page.getByRole('switch',{name:'Disabled switch'}).isDisabled());
  await page.emulateMedia({reducedMotion:'reduce'});await a.click();assert.equal(await a.evaluate(el => getComputedStyle(el).transitionDuration), '0s');
  await sw.focus();await page.keyboard.press('Space');assert.equal(await sw.getAttribute('aria-checked'),'false');
  assert.deepEqual(errors,[]);
 }finally{await browser?.close();await server.close();}
});
