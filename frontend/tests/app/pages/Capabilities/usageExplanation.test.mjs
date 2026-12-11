import assert from 'node:assert/strict';
import test from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {UsageRules} from '../../../../app/components/usage/UsageExplanation.tsx';
const render=topic=>renderToStaticMarkup(createElement(UsageRules,{topic}));
test('未记录真实消费不按估算扣费，仅依据网关实际消费对账结算',()=>{
 const html=render('unknown');assert.match(html,/未记录到真实消费/);assert.match(html,/不按估算扣费/);assert.match(html,/网关实际消费记录补齐结算/);
 assert.doesNotMatch(html,/释放预留/);
});
test('周期连续30天，兴趣是生活子集',()=>{
 assert.match(render('balance'),/真实时间连续30天/);assert.match(render('balance'),/剩余额度不结转/);
 assert.match(render('scope'),/兴趣是生活的子项/);
});
