import assert from "node:assert/strict";
import test from "node:test";
import { lifeEligibilityHint } from "../../../../app/components/role/lifeEligibility.ts";

const reset = { reason: "daily_generation_limit", next_eligible_at: Date.parse("2026-10-19T16:00:00Z") / 1000, timezone_name: "Asia/Singapore" };

test("浏览器处于美西时，活动门槛仍显示角色时区的最早时点", () => {
  const previous = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  try {
    const result = lifeEligibilityHint(reset);
    assert.match(result, /下一次日常活动最早可尝试 2026\/10\/20 00:00:00（Asia\/Singapore）/);
    assert.match(result, /仍需可用账号额度与活动条件/);
    assert.doesNotMatch(result, /10\/19|明天继续/);
  } finally {
    if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous;
  }
});

test("间隔等待使用角色时区，不把间隔结束说成次数重置", () => {
  const result = lifeEligibilityHint({ ...reset, reason: "generation_interval", timezone_name: "Asia/Tokyo" });
  assert.match(result, /最早可尝试 2026\/10\/20 01:00:00（Asia\/Tokyo）/);
  assert.doesNotMatch(result, /下一天开始于/);
});

test("预算阻塞与普通等待不因旧时间提示可重试", () => {
  assert.equal(lifeEligibilityHint({ ...reset, reason: "budget_paused" }), undefined);
  assert.equal(lifeEligibilityHint({ ...reset, reason: "waiting" }), undefined);
});

test("旧服务缺少时区或时间异常时给本地日规则，不猜浏览器时间", () => {
  for (const value of [{ ...reset, timezone_name: undefined }, { ...reset, timezone_name: "Invalid/Zone" },
    { ...reset, next_eligible_at: null }, { ...reset, next_eligible_at: Number.NaN }]) {
    assert.match(lifeEligibilityHint(value), /等待下一次日常活动/);
    assert.doesNotMatch(lifeEligibilityHint(value), /2026|09:00/);
  }
});
