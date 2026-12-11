import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const handlers = new Map(), shown = [], opened = [];
let binding = null;
vm.runInNewContext(readFileSync(new URL('../../../public/t2-push-sw.js', import.meta.url),'utf8'),{
  self:{location:{origin:'https://t2.example'},clients:{matchAll:async()=>[],openWindow:url=>opened.push(url)},addEventListener:(name, cb)=>handlers.set(name,cb),registration:{showNotification:(...args)=>shown.push(args)}},
  caches:{match:async()=>binding ? {text:async()=>binding} : null}, Number, String, URL,
});
async function push(payload) {
  let pending;
  handlers.get('push')({data:{json:()=>payload},waitUntil:value=>pending=value});
  await pending;
}
await push({session_id:'A',body:'A 正文'});
binding='B';
await push({session_id:'A',body:'A 正文'});
await push({body:'旧格式'});
assert.equal(shown.length,0);
await push({session_id:'B',body:'B 正文'});
assert.equal(shown[0][1].body,'B 正文');
binding=null;
await push({session_id:'B',body:'关闭后的正文'});
assert.equal(shown.length,1);
async function click(data) {
  let pending;
  handlers.get('notificationclick')({notification:{data,close(){}},waitUntil:value=>pending=value});
  await pending;
}
await click(shown[0][1].data);
assert.equal(opened.length,0);
binding='B';
await click(shown[0][1].data);
assert.equal(opened.length,1);
console.log('PASS service worker account isolation');
