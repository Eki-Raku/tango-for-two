import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { createElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import {
  addDecimalAsciis, buildCreditExample, divideFloorDecimalTexts, formatRoutePricing,
  isSearchApiRoute, isValidRoutePricing, resolveTokenRates, scaleDecimalAscii, selectExampleRoute,
} from '../../../app/lib/credit-pricing.ts';
import { creditNumber } from '../../../app/lib/usage-format.ts';
import { CreditRulesTrigger } from '../../../app/components/usage/CreditRulesDialog.tsx';
import { UsageRules } from '../../../app/components/usage/UsageExplanation.tsx';
import { PersonalUsageOverview } from '../../../app/features/settings/PersonalUsageOverview.tsx';
import { buildPlatformCatalogGroups } from '../../../app/features/settings/modelHierarchy.ts';
import { ModelTrackDeck } from '../../../app/features/settings/ModelTrackDeck.tsx';

const token = { mode: 'token', input_per_1m: '0.01', output_per_1m: '0.02' };
const chat = { purpose: 'chat', model_name: 'Gemini 4 Neon', pricing: token };
const image = { purpose: 'image', model_name: 'Image Studio', pricing: { mode: 'request', unit_rate: '25' } };
const tieredChat = { purpose: 'chat', model_name: 'Tiered Model', pricing: { mode: 'tiered_expr' } };
const search = { purpose: 'web_search', model_name: 'Unused search model', web_search_adapter: 'search_api', pricing: token };
const tokenLabel = '输入 0.01 / 输出 0.02 Credits · 每 1M Tokens';
const render = (Component, props) => renderToStaticMarkup(createElement(Component, props));

test('token rates, sample cost, and quota estimate stay exact with locale-specific grouping', t => {
  const original = BigInt.prototype.toLocaleString;
  for (const [locale, runs, largeSample] of [
    ['en-US', '33,333', '3,000'],
    ['de-DE', '33.333', '3.000'],
    ['fr-FR', '33\u202f333', '3\u202f000'],
    ['zh-CN', '33,333', '3,000'],
  ]) {
    t.mock.method(BigInt.prototype, 'toLocaleString', function () { return original.call(this, locale); });
    try {
      const sample = buildCreditExample(chat, '1');
      assert.deepEqual(
        [sample.inputPer1m, sample.outputPer1m, sample.sampleCredits, sample.estimatedSampleRuns],
        ['0.01', '0.02', '0', runs],
        locale,
      );
      assert.equal(resolveTokenRates(token).sampleCreditsAscii, '0.00003', locale);
      const grouped = { ...token, input_per_1m: '1000000', output_per_1m: '2000000' };
      assert.equal(resolveTokenRates(grouped).sampleCreditsAscii, '3000', locale);
      const large = buildCreditExample({ ...chat, pricing: grouped }, '30000');
      assert.equal(large.sampleCredits, largeSample, locale);
      assert.equal(large.estimatedSampleRuns, '10', locale);
    } finally {
      t.mock.restoreAll();
    }
  }
});

test('decimal calculations handle unsafe integers and reject invalid or unbounded inputs', () => {
  assert.equal(scaleDecimalAscii('1e20', 6), '100000000000000000000000000');
  assert.equal(addDecimalAsciis('1e20', '0.00000001'), '100000000000000000000.00000001');
  assert.equal(divideFloorDecimalTexts('100000000000000000001', '3'), '33,333,333,333,333,333,333');
  assert.equal(buildCreditExample({ ...image, pricing: { mode: 'request', unit_rate: '1e20' } }, '2e20').estimatedRuns, '2');
  for (const invalid of ['-0.1', '1e99999999999', '1e-101', '1e', '1'.repeat(151)]) {
    assert.equal(scaleDecimalAscii(invalid, 0), null, invalid);
    assert.equal(buildCreditExample({ ...chat, pricing: { ...token, input_per_1m: invalid } }, '1'), null, invalid);
    assert.equal(buildCreditExample({ ...image, pricing: { mode: 'request', unit_rate: invalid } }, '1'), null, invalid);
  }
  assert.equal(scaleDecimalAscii('9'.repeat(150) + 'e1', 0), null);
  assert.equal(scaleDecimalAscii('1', 1e9), null);
  assert.equal(scaleDecimalAscii('1', 0.5), null);
});

test('normalized per-million rates and tiered_expr format cleanly and free usage has no run estimate', () => {
  const normalized = { mode: 'token', input_per_1m: '1E-2', output_per_1m: '0.0200' };
  assert.equal(formatRoutePricing({ ...chat, pricing: normalized }), tokenLabel);
  assert.equal(formatRoutePricing(tieredChat), '按用量、上下文或时段计价，以实际消费为准');
  assert.equal(isValidRoutePricing({ mode: 'tiered_expr' }), true);
  assert.deepEqual(buildCreditExample(tieredChat, '1'), { kind: 'tiered_expr', modelName: 'Tiered Model' });
  assert.equal(buildCreditExample(chat, '0').estimatedSampleRuns, null);
  assert.equal(divideFloorDecimalTexts('1', '0'), null);
  assert.equal(buildCreditExample(chat, '0.00001').estimatedSampleRuns, '0');
  const free = { ...chat, pricing: { mode: 'token', input_per_1m: '0', output_per_1m: '0' } };
  assert.equal(buildCreditExample(free, '1').sampleCredits, '0');
  assert.equal(buildCreditExample(free, '1').estimatedSampleRuns, null);
  const freeRequest = { ...image, pricing: { mode: 'request', unit_rate: '0' } };
  assert.equal(formatRoutePricing(freeRequest), '每次 0 Credits');
  assert.equal(buildCreditExample(freeRequest, '1').estimatedRuns, null);
  assert.equal(buildCreditExample(image, '0').estimatedRuns, null);
});

test('long scientific token rates truncate for display and keep exact sample costs', () => {
  const inputPer1m = `1.${'9'.repeat(60)}e-94`;
  const pricing = { ...token, input_per_1m: inputPer1m, output_per_1m: '0' };
  const sampleCreditsAscii = `0.${'0'.repeat(96)}1${'9'.repeat(60)}`;
  assert.ok(sampleCreditsAscii.length > 150);
  assert.deepEqual(resolveTokenRates(pricing), {
    inputPer1m: '0',
    outputPer1m: '0',
    sampleCreditsAscii,
    sampleCredits: '0',
  });
  assert.equal(formatRoutePricing({ ...chat, pricing }), '输入 0 / 输出 0 Credits · 每 1M Tokens');
  assert.equal(buildCreditExample({ ...chat, pricing }, '4e-97').estimatedSampleRuns, '2');
});

test('request-only packages, embedding, and direct search use the appropriate examples', () => {
  assert.equal(selectExampleRoute([search, image]), image);
  assert.deepEqual(buildCreditExample(image, '101'), {
    kind: 'request', modelName: 'Image Studio', unitRate: '25', estimatedRuns: '4',
  });
  assert.equal(formatRoutePricing(search), '搜索引擎 API');
  assert.equal(selectExampleRoute([search]), null);
  assert.equal(buildCreditExample(search, '1'), null);
  const embedding = { ...chat, purpose: 'embedding', model_name: 'Vector Model' };
  assert.equal(selectExampleRoute([chat, embedding], 'embedding'), embedding);
  const example = buildCreditExample(embedding, '1');
  assert.equal(example.sampleTokensLabel, '1,000 输入 tokens');
  assert.equal(example.sampleCredits, '0');
  assert.equal(example.estimatedSampleRuns, '100,000');
  assert.equal(example.sampleActionLabel, '同等用量调用');
  assert.equal(isValidRoutePricing({ mode: 'unsupported', unit_rate: '1' }), false);
  assert.equal(isValidRoutePricing({ unit: 'token', input_rate: '1', output_rate: '2' }), false);
});

test('formula markup binds the real model, tiered pricing, and quota source to its entry point', () => {
  const issuedDefault = render(UsageRules, { topic: 'formula', routes: [search, chat, image], cycleGrant: '1' });
  assert.doesNotMatch(issuedDefault, /1 Credit = \$1/);
  const issued = render(UsageRules, { topic: 'formula', routes: [search, chat, image], cycleGrant: '1', showDollarRate: true });
  assert.match(issued, /<h4>当前模型 Gemini 4 Neon<\/h4>/);
  assert.match(issued, /每 1M Tokens 单价/);
  assert.match(issued, /按网关实际消费结算/);
  assert.match(issued, /1 Credit = \$1/);
  assert.match(issued, /1,000 输入 \+ 1,000 输出 tokens ≈ 0 Credits/);
  assert.match(issued, /1 Credits 约合 33,333 次同等对话/);
  assert.match(issued, /每次 25 Credits/);
  assert.match(issued, /本周期已发放额度/);
  assert.doesNotMatch(issued, /Unused search model|套餐每周期配置额度|单 token 费率|消耗 Credits =/);
  const tieredHtml = render(UsageRules, { topic: 'formula', routes: [tieredChat], cycleGrant: '10' });
  assert.match(tieredHtml, /<h4>当前模型 Tiered Model<\/h4>/);
  assert.match(tieredHtml, /按用量、上下文或时段计价，以实际消费为准/);
  const configured = render(UsageRules, { topic: 'formula', route: image, routes: [chat], cycleGrant: '100', quotaKind: 'configured' });
  assert.match(configured, /<h4>当前模型 Image Studio<\/h4>/);
  assert.match(configured, /该套餐每周期配置额度/);
  assert.match(configured, /100 Credits 约可使用 4 次/);
  assert.doesNotMatch(configured, /Gemini 4 Neon|本周期已发放额度/);
  for (const pricing of [null, { mode: 'request', unit_rate: '-25' }]) {
    const unpriced = render(UsageRules, { topic: 'formula', route: { ...image, pricing }, routes: [chat] });
    assert.match(unpriced, /当前模型暂未同步单价/);
    assert.doesNotMatch(unpriced, /Gemini 4 Neon/);
  }
  assert.match(render(UsageRules, { topic: 'formula', routes: [] }), /当前模型暂未同步单价/);
});

test('package offer card keeps model prices in per-purpose help and the quota estimate in the formula', () => {
  const source = readFileSync(new URL('../../../app/features/settings/PackageCommerce.tsx', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source + '\nexport { OfferCard };', { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } });
  const vision = { purpose: 'vision', model_name: 'Vision Studio', pricing: { mode: 'request', unit_rate: '7' } };
  const thinkingChat = { ...chat, thinking: true };
  const offer = { id: 4, name: '创作套餐', group: { id: 4, credits_per_cycle: '70' }, duration_days: 30, routes: [thinkingChat, vision, image, search] };
  const decks = new Map();
  const InspectDeck = props => {
    decks.set(props.label, props);
    return createElement(ModelTrackDeck, props);
  };
  let expanded = false;
  const dependencies = {
    react: { useState: () => [{ chat: expanded }] },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '~/lib/usage-format': { creditNumber },
    '~/lib/credit-pricing': { isSearchApiRoute, isValidRoutePricing },
    '~/components/usage/CreditRulesDialog': { CreditRulesTrigger },
    './modelHierarchy': { buildPlatformCatalogGroups },
    './ModelTrackDeck': { ModelTrackDeck: InspectDeck },
  };
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: name => dependencies[name] ?? {} });
  const html = render(exports.OfferCard, { offer });
  assert.match(html, /<ul [^>]*aria-label="包含的模型用途"/);
  assert.equal((html.match(/<li /g) ?? []).length, 3);
  for (const label of ['创作套餐', '1 项与默认不同', 'Gemini 4 Neon', 'Image Studio', '搜索引擎 API']) {
    assert.ok(html.includes(label), label);
  }
  assert.doesNotMatch(html, /Unused search model|Vision Studio|每次 25 Credits|1 Credit =/);
  const parentHelp = renderToStaticMarkup(decks.get('聊天').feeTooltip);
  assert.ok(parentHelp.includes(tokenLabel));
  assert.match(parentHelp, /能力：思考模式/);
  assert.doesNotMatch(parentHelp, /1 Credit = \$1/);
  assert.match(renderToStaticMarkup(decks.get('图像生成').feeTooltip), /每次 25 Credits/);

  expanded = true;
  const detail = render(exports.OfferCard, { offer });
  for (const label of ['Vision Studio', '查看 创作套餐 · 视觉 模型费用']) {
    assert.ok(detail.includes(label), label);
  }
  assert.doesNotMatch(detail, /每次 7 Credits|查看 创作套餐 · 视觉 Credit 计算方式/);
  const children = decks.get('聊天').children;
  const visionHelp = renderToStaticMarkup(children.find(child => child.id === 'vision').feeTooltip);
  assert.match(visionHelp, /每次 7 Credits/);
  assert.doesNotMatch(visionHelp, /1 Credit = \$1/);
  const diary = children.find(child => child.id === 'diary');
  assert.equal(diary.modelText, chat.model_name);
  assert.ok(renderToStaticMarkup(diary.feeTooltip).includes(tokenLabel));
  assert.match(renderToStaticMarkup(decks.get('网页搜索').feeTooltip), /按搜索引擎 API 计费/);
  assert.match(render(UsageRules, { topic: 'formula', routes: offer.routes, cycleGrant: '70' }), /当前模型 Gemini 4 Neon/);
});

test('closed usage overview keeps model prices and token wording inside the dialog', () => {
  const html = render(PersonalUsageOverview, { data: {
    cycle: { id: 'paid', grant: '1', available: '0.75', settled: '0.25', reserved: '0' },
    platform_package: { routes: [chat, image] },
  } });
  assert.match(html, /可用 credits/);
  assert.match(html, /本周期额度/);
  assert.doesNotMatch(html, /token|Gemini 4 Neon/i);
});
