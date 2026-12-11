import assert from 'node:assert/strict';
import test from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {CreditsMeter,UsageDetails} from '../../../../app/components/usage/CreditsMeter.tsx';
import {PersonalUsageOverview} from '../../../../app/features/settings/PersonalUsageOverview.tsx';
import {creditRatio,percentNumber,usageTimezone,usageDate} from '../../../../app/lib/usage-format.ts';
import {percentRange} from '../../../../app/pages/Capabilities/CapabilityCostPreview.tsx';
import {RoleUsageDetails} from '../../../../app/pages/Capabilities/CapabilityUsage.tsx';

const cycle={id:'cycle',starts_at:'2026-11-05T00:00:00Z',ends_at:'2026-12-05T00:00:00Z',grant:'500000',settled:'12000',available:'488000'};
const usage={credits:'12000',pending_reconcile_calls:1,unattributed_credits:'250',calls:5,unknown_calls:2,measured_tokens:100,byok_calls:1,byok_tokens:50};
const render=props=>renderToStaticMarkup(createElement(CreditsMeter,{title:'兴趣',cycle,usage,...props}));
test('本项消费与账号额度比例精确，小于一格仍有可见比例',()=>{
 const html=render();assert.match(html,/2.4%/);assert.match(html,/width:2.4%/);assert.match(html,/12,000/);assert.match(html,/明细/);
});
test('零分母不除零，读取失败不冒充0',()=>{
 assert.match(render({cycle:{...cycle,grant:'0'}}),/未分配额度/);
 const html=render({cycle:undefined,usage:undefined,error:'无法读取'});assert.match(html,/无法读取/);assert.doesNotMatch(html,/0 credits|NaN|Infinity/);
});
test('账号账本显示消费与可用而不呈现预扣金额；自定义模型和未返回用量单列',()=>{
 const html=renderToStaticMarkup(createElement(PersonalUsageOverview,{data:{cycle,usage}}));
 for(const label of ['已消费','可用','488,000','周期汇总归账'])assert.ok(html.includes(label));
 assert.doesNotMatch(html,/处理中预留/);
 const detail=renderToStaticMarkup(createElement(UsageDetails,{usage}));
 assert.match(detail,/待入账 1 次/);assert.match(detail,/周期汇总归账/);assert.match(detail,/用量未返回 · 未扣费/);assert.match(detail,/自定义模型/);
});

test('账号摘要保持两位截断，仅在存在截断差异时展开精确金额', () => {
  const data = {cycle: {...cycle, grant: '40.00000000', settled: '0.00015400', available: '39.99984600'}, usage};
  const html = renderToStaticMarkup(createElement(PersonalUsageOverview, {data}));
  assert.match(html, /39\.99/);
  assert.match(html, /<details class="credit-consumption-detail"><summary><span class="credit-consumption-main">0 <small>credits<\/small><\/span>/);
  assert.match(html, /精确金额<\/span><\/summary><div class="credit-consumption-exact-panel"><p class="credit-consumption-exact-value">0\.000154 <small>credits<\/small>/);
  const exactInt = renderToStaticMarkup(createElement(PersonalUsageOverview, {data: {cycle: {...cycle, settled: '12.00000000'}, usage}}));
  assert.doesNotMatch(exactInt, /精确金额/);
  const unavailable = renderToStaticMarkup(createElement(PersonalUsageOverview, {data: {...data, account_usage_status: 'unavailable'}}));
  assert.doesNotMatch(unavailable, /精确金额/);
});

test('角色构成以当前角色已确认消费为分母，生活全占角色不等于占满账号',()=>{
 const data={cycle,total:usage,nodes:[{id:'life',label:'日常生活',usage,shared_with:null},{id:'interest',label:'兴趣',usage,shared_with:'life'}],unattributed_calls:0};
 for(const name of ['星弦','林间']){
  const html=renderToStaticMarkup(createElement(RoleUsageDetails,{data,roleName:name}));
  assert.ok(html.includes(name+' · 本周期消费'));assert.match(html,/12,000/);
  assert.match(html,/role-credit-track/);assert.match(html,/width:100%/);assert.match(html,/占比按当前角色本周期已确认消费计算/);
  assert.match(html,/aria-label="日常生活占当前角色已确认消费"/);
  assert.equal((html.match(/role-credit-row-label/g)||[]).length,1);
 }
 assert.match(render(),/占账号额度 2.4%/);
});
test('微量占比不显示零，零grant和缺数据分别表达',()=>{
 assert.equal(creditRatio('0.00000001','500000').label,'＜0.01%');
 assert.equal(creditRatio('0','500000').label,'0%');
 assert.equal(creditRatio('1','0').label,'未分配额度');
 assert.match(render({usage:{...usage,credits:'0.00000001'}}),/＜0.01%/);
 const html=renderToStaticMarkup(createElement(RoleUsageDetails,{data:{cycle,total:usage,nodes:[{id:'memory',label:'记忆',usage:null,shared_with:null}],unattributed_calls:0},roleName:'星弦'}));
 assert.match(html,/无消费/);assert.doesNotMatch(html,/用量未返回/);
});

test('预估百分比精确判断最小显示阈值并截断，区间合并相同的显示值', () => {
  for (const [amount, expected] of [
    ['0.0099999999999999999', '＜0.01'],
    ['1e-8', '＜0.01'],
    [`1.${'9'.repeat(60)}e-100`, '＜0.01'],
    ['0.01', '0.01'],
    ['-0.004', '0'],
    ['0', '0'],
    ['386.0399', '386.03'],
  ]) {
    assert.equal(percentNumber(amount), expected, amount);
    assert.equal(percentRange({low: amount, high: amount}), `${expected}%`, amount);
  }
  assert.equal(percentRange({low: '1e-8', high: '0.0099999999999999999'}), '＜0.01%');
  assert.equal(percentRange({low: '0.0099999999999999999', high: '0.01'}), '＜0.01–0.01%');
});

test('Credits 占比精确截断并保留符号、无效金额和未分配额度状态', () => {
  for (const [amount, grant, value, label] of [
    ['29', '100', 29, '29%'],
    ['100', '180', 55.55, '55.55%'],
    ['50', '180', 27.77, '27.77%'],
    ['-1', '3', -33.33, '-33.33%'],
    ['-0.0001', '100', 0, '0%'],
    ['bad', '100', 0, '—'],
    ['1', '0', 0, '未分配额度'],
    ['1', '-1', 0, '未分配额度'],
  ]) {
    assert.deepEqual(creditRatio(amount, grant), {value, label}, `${amount} / ${grant}`);
  }
  const tiny = creditRatio('1', '1e100');
  assert.equal(tiny.label, '＜0.01%');
  assert.ok(tiny.value > 0 && tiny.value < 0.01);

  const leadingDigits = '9'.repeat(146);
  const huge = creditRatio(`${leadingDigits}e100`, '1e-100');
  const exactPercent = BigInt(`${leadingDigits}${'0'.repeat(202)}`);
  assert.equal(huge.label, `${exactPercent.toLocaleString()}%`);
  assert.ok(Number.isFinite(huge.value) && huge.value > 0);
});
test('刷新失败保留旧值，未更新在原头部而非新增正文段落',()=>{
 const html=render({error:'读取失败'});assert.match(html,/12,000/);assert.match(html,/未更新/);
 assert.doesNotMatch(html,/<p[^>]*>未更新/);
});
test('混合token明确全部已返回部分，自定义全未知不伪装为0token',()=>{
 const mixed=renderToStaticMarkup(createElement(UsageDetails,{usage:{...usage,measured_tokens:6050,byok_tokens:50,token_unknown_calls:1}}));
 assert.match(mixed,/已返回 token 总数/);assert.match(mixed,/6,050/);assert.match(mixed,/已返回 50 token/);
 assert.doesNotMatch(mixed,/平台已返回用量|BYOK|待核实/);
 const unknown=renderToStaticMarkup(createElement(UsageDetails,{usage:{...usage,calls:1,measured_tokens:0,byok_calls:1,byok_tokens:0,unknown_calls:1,token_unknown_calls:1}}));
 assert.match(unknown,/用量未返回/);assert.doesNotMatch(unknown,/0 token/);
});
test('周期显示时区按展示偏好、用户时区、浏览器依次选择',()=>{
 assert.equal(usageTimezone({display_timezone:'America/Los_Angeles',user_timezone:'Asia/Taipei'},'UTC'),'America/Los_Angeles');
 assert.equal(usageTimezone({user_timezone:'Asia/Taipei'},'UTC'),'Asia/Taipei');
 assert.equal(usageTimezone(null,'Europe/London'),'Europe/London');
 assert.equal(usageDate('2026-11-05T00:30:00Z','America/Los_Angeles'),'11/04');
 assert.equal(usageDate('2026-11-05T00:30:00Z','Asia/Taipei'),'11/05');
});

test('成功角色响应的null和可靠0类别均为空消费，未知仅取明确计数',()=>{
 const data={cycle,total:usage,unattributed_calls:0,nodes:[
  {id:'memory',label:'记忆',usage:null,shared_with:null},
  {id:'life',label:'生活',usage:{...usage,credits:'0',unknown_calls:0},shared_with:null},
  {id:'dialogue',label:'聊天',usage:{...usage,credits:'0',unknown_calls:2},shared_with:null}]};
 const html=renderToStaticMarkup(createElement(RoleUsageDetails,{data,roleName:'星弦'}));
 assert.equal((html.match(/>无消费</g)||[]).length,2);
 assert.equal((html.match(/用量未返回 2 次/g)||[]).length,1);
 assert.match(html,/无已确认消费/);
});


test('回顾实际消费单行单列，未知用量不宣称免费',()=>{
 const data={cycle,total:usage,nodes:[],recall_usage:{...usage,credits:'0',unknown_calls:2},unattributed_calls:0};
 const html=renderToStaticMarkup(createElement(RoleUsageDetails,{data}));
 assert.equal((html.match(/<strong>回顾往事<\/strong>/g)||[]).length,1);
 assert.match(html,/无已确认消费/); assert.match(html,/用量未返回 2 次/);
});

test('角色构成比例不使用账号发放额度，兴趣只作生活子项，记忆及其他保留',()=>{
 const amount=credits=>({...usage,credits,unknown_calls:0,byok_calls:0});
 const data={cycle,total:amount('180'),unattributed_calls:0,interest_usage:amount('30'),sharing_usage:amount('20'),other_usage:amount('0'),nodes:[
  {id:'dialogue',label:'聊天',usage:amount('50'),shared_with:null},
  {id:'memory',label:'记忆与纠正',usage:amount('10'),shared_with:null},
  {id:'life',label:'日常生活',usage:amount('100'),shared_with:null},
  {id:'interest',label:'持续兴趣',usage:amount('30'),shared_with:'life'}]};
 const html=renderToStaticMarkup(createElement(RoleUsageDetails,{data}));
 assert.match(html,/aria-valuenow="55\.55" aria-valuetext="55\.55%"/);
 assert.match(html,/aria-valuenow="27\.77" aria-valuetext="27\.77%"/);
 assert.match(html,/含持续兴趣 30 credits/);
 assert.equal((html.match(/role-credit-row-label/g)||[]).length,5);
 assert.match(html,/记忆与纠正/);assert.match(html,/其他用途/);
 assert.ok(html.indexOf('日常生活')<html.indexOf('聊天'));
 const small=renderToStaticMarkup(createElement(RoleUsageDetails,{data:{...data,nodes:[{id:'life',label:'日常生活',usage:amount('0.0000001'),shared_with:null}]}}));
 assert.match(small,/＜0.01%/);
});

test('角色用量的小额消费显示为 0 credits，精确零值随未知调用显示无已确认消费', () => {
  for (const [credits, expected] of [['0.004', '0 credits'], ['0E-8', '无已确认消费']]) {
    const total = {...usage, credits, calls: 3, unknown_calls: 3, byok_calls: 0};
    const nodes = [{id: 'life', label: '日常生活', usage: total, shared_with: null}];
    const html = renderToStaticMarkup(createElement(RoleUsageDetails, {
      data: {cycle, total, nodes, unattributed_calls: 0},
    }));
    assert.ok(html.includes(`<strong>日常生活</strong><span>${expected}</span>`), credits);
    assert.match(html, /用量未返回 3 次/);
    assert.doesNotMatch(html, /<span>无消费<\/span>/);
    if (credits === '0.004') {
      assert.doesNotMatch(html, /无已确认消费/);
      assert.match(html, /aria-valuenow="100" aria-valuetext="100%"/);
    }
  }
});

test('最近调用复用用途名称，待确认金额不展示零，BYOK保持未知tokens',()=>{
 const recent=(purpose,credits,billing_source='platform')=>({created_at:'2026-11-11T00:00:00Z',purpose,credits,billing_source,status:'completed',usage_quality:'unknown',input_tokens:null,output_tokens:null,total_tokens:null});
 const data={cycle,total:usage,nodes:[],unattributed_calls:0,recent_calls:[recent('memory.deep_recall',null),recent('chat.reply',null,'custom'),recent('life.advance','12')]};
 const html=renderToStaticMarkup(createElement(RoleUsageDetails,{data}));
 assert.match(html,/回顾往事/);assert.match(html,/生活推进/);assert.match(html,/用量待确认 · 不计作 0/);
 assert.match(html,/输入 未知 \/ 输出 未知 tokens · 不扣平台额度/);
 assert.doesNotMatch(html,/0 credits|输入 0|输出 0/);
});
