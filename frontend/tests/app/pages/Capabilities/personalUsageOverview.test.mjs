import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {PersonalUsageOverview,creditNumber} from '../../../../app/features/settings/PersonalUsageOverview.tsx';
import {isZeroCredit} from '../../../../app/lib/usage-format.ts';
import {lookupUserMessage} from '../../../../app/lib/error-messages.ts';
const cycle={grant:'500000',settled:'12000',available:'488000',balance_state:'observed'};
test('账号呈现单池账本与待入账，不显示虚拟预扣金额',()=>{
 const html=renderToStaticMarkup(createElement(PersonalUsageOverview,{data:{cycle,usage:{calls:3,pending_calls:1,pending_reconcile_calls:2,credits:'12000',measured_tokens:0,unknown_calls:0,byok_calls:0,byok_tokens:0}}}));
 for(const text of ['本周期额度','已消费','待入账与处理中','可用','500,000','12,000','3','488,000'])assert.ok(html.includes(text));
 assert.doesNotMatch(html,/处理中预留|每日|可选增强|token|不限额/);
 assert.match(lookupUserMessage('LLM-2006'),/账号可用Credits/);

 const syncingHtml=renderToStaticMarkup(createElement(PersonalUsageOverview,{data:{cycle:{grant:'500000',settled:'12000',ledger_remaining:'488000',available:null,balance_state:'syncing'}}}));
 for(const text of ['同步中','账本参考余量','488,000'])assert.ok(syncingHtml.includes(text));
});
test('Credits 文本截断到两位，完整保留超出 JS 安全范围的整数部分', () => {
  for (const [amount, expected] of [
    ['12345678901234567890.12345678', '12,345,678,901,234,567,890.12'],
    ['12000.00000000', '12,000'],
    ['386.0399', '386.03'],
    ['20.86035', '20.86'],
    ['0.004', '0'],
    ['-0.004', '0'],
    ['-0.019', '-0.01'],
  ]) {
    assert.equal(creditNumber(amount), expected, amount);
  }
  const maxLengthInteger = '987'.repeat(50);
  assert.equal(creditNumber(maxLengthInteger), BigInt(maxLengthInteger).toLocaleString());
  for (const amount of ['9'.repeat(151), '1e101']) {
    assert.throws(() => creditNumber(amount), {name: 'RangeError', message: 'Credits金额超出范围'}, amount);
  }
});

test('Credits 精确零值判断区分微量金额、非法值与超范围值', () => {
  for (const amount of ['0', '0E-8', '-0.00']) {
    assert.equal(isZeroCredit(amount), true, amount);
  }
  for (const amount of ['0.004', '-0.004', '1e-100', '', 'bad', '1e-400']) {
    assert.equal(isZeroCredit(amount), false, amount);
  }
});

test('账号明细字段和值一一对应，处理中不误标为金额',async()=>{
 const {AccountUsageHistory}=await import('../../../../app/features/settings/PersonalUsageSection.tsx');
 const html=renderToStaticMarkup(createElement(AccountUsageHistory,{items:[{purpose:'life.advance',billing_source:'platform',credits:'12.5',calls:7,pending_calls:2,unknown_calls:3}]}));
 for(const [label,value] of [['消费 credits','12.5'],['调用','7'],['处理中','2'],['用量未返回','3']])assert.ok(html.includes(`<td data-label="${label}">${value}</td>`));
 assert.equal((html.match(/<th scope="col">/g)||[]).length,6);
 assert.equal((html.match(/<td /g)||[]).length,6);
});

test('科学计数法先按十进制展开再截断，异常金额不吞为零',()=>{
 for(const [value,expected] of [['0E-8','0'],['-0.00e+100','0'],['1E-8','0'],['1.23456789E2','123.45'],['1234.56E-2','12.34'],['1e+20','100,000,000,000,000,000,000']])assert.equal(creditNumber(value),expected,value);
 assert.throws(()=>creditNumber('not-a-decimal'),/Credits金额格式无效/);
 const html=renderToStaticMarkup(createElement(PersonalUsageOverview,{data:{cycle:{grant:'500000',settled:'0E-8',reserved:'0E-8',available:'500000'}}}));
 assert.ok(html.includes('500,000'));assert.doesNotMatch(html,/0E-8|BigInt|NaN/);
});

test('账号明细只在所有调用用量未知且金额精确为零时显示用量未返回', async () => {
  const {AccountUsageHistory} = await import('../../../../app/features/settings/PersonalUsageSection.tsx');
  for (const [credits, expected] of [['0.004', '0'], ['0E-8', '用量未返回']]) {
    const items = [{purpose: 'life.advance', billing_source: 'platform', credits, calls: 3, unknown_calls: 3}];
    const html = renderToStaticMarkup(createElement(AccountUsageHistory, {items}));
    assert.ok(html.includes(`<td data-label="消费 credits">${expected}</td>`), credits);
    assert.match(html, /<td data-label="用量未返回">3<\/td>/);
  }
});

test('用量空缓存不重试，真实周期只在到期时刷新一次', () => {
  const source = readFileSync(new URL('../../../../app/features/settings/PersonalUsageSection.tsx', import.meta.url), 'utf8');
  const code = ts.transpileModule(source, {compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  }}).outputText;
  const effects = [], timers = [];
  let effectIndex = 0, reloads = 0, data;
  let now = Date.UTC(2026, 0, 1);
  const reload = () => { reloads++; };
  const dependencies = {
    react: {useEffect(effect, dependencies) {
      const i = effectIndex++;
      const previous = effects[i];
      if (previous && dependencies.every((value, index) => Object.is(value, previous.dependencies[index]))) return;
      previous?.cleanup?.();
      effects[i] = {dependencies, cleanup: effect()};
    }},
    'react/jsx-runtime': {jsx: createElement, jsxs: createElement},
    '~/stores/authStore': {useAuthStore: () => null},
    '~/lib/usage-format': {usageDate: () => '', usageTimezone: () => ''},
    './useSettingsApi': {useSettingsApi: () => ({}), useSettingsResource: () => ({data, reload})},
  };
  const exports = {};
  const document = {addEventListener() {}, removeEventListener() {}};
  new Function('require', 'exports', 'document', 'setTimeout', 'clearTimeout', 'Date', code)(
    name => dependencies[name] ?? new Proxy({}, {get: (_, key) => key}), exports, document,
    (callback, delay) => {
      const timer = {callback, delay, cancelled: false};
      timers.push(timer);
      return timer;
    },
    timer => { timer.cancelled = true; },
    {now: () => now, parse: Date.parse},
  );
  const render = cycle => {
    effectIndex = 0;
    data = {cycle, group: {name: '测试额度'}, items: []};
    exports.PersonalUsageSection({});
  };
  const fireTimer = timer => {
    assert.equal(timer.cancelled, false);
    now += timer.delay;
    timer.callback();
  };
  const ends_at = new Date(now - 2_000).toISOString();
  render({id: 'local', ends_at});
  assert.equal(timers.length, 0);
  render({id: 'paid', ends_at});
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 1_000);
  fireTimer(timers[0]);
  render({id: 'paid', ends_at});
  assert.equal(reloads, 1);
  assert.equal(timers.length, 1);
  const month = {id: 'new-cycle', ends_at: new Date(now + 30 * 24 * 60 * 60 * 1_000).toISOString()};
  render(month);
  assert.equal(timers.length, 2);
  assert.equal(timers[1].delay, 2_147_483_647);
  fireTimer(timers[1]);
  assert.equal(reloads, 1);
  assert.equal(timers.length, 3);
  assert.equal(timers[2].delay, Date.parse(month.ends_at) - now + 100);
  fireTimer(timers[2]);
  render(month);
  assert.equal(reloads, 2);
  assert.equal(timers.length, 3);

  render({id: 'next-cycle', ends_at: new Date(now + 30 * 24 * 60 * 60 * 1_000).toISOString()});
  fireTimer(timers[3]);
  render({id: 'local', ends_at});
  assert.equal(timers[4].cancelled, true);
  assert.equal(reloads, 2);
});
