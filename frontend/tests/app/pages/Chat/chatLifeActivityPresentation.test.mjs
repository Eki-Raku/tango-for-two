import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { ChatLifeActivitySummary } from "../../../../app/pages/Chat/ChatLifeActivitySummary.tsx";

const base = {
  activity_key: "synthetic-map",
  title: "同标题的地图整理",
  description: null,
  status: "active",
  current_step: { title: "核对路线", status: "pending", plan_date: "2026-09-17", plan_window_start: "09:00" },
  latest_result: { summary: "已检查第一条路线", result_suppressed: false },
  next_step: null,
};

function render(activity, isCurrent = true) {
  return renderToStaticMarkup(createElement(ChatLifeActivitySummary, { activity: { ...base, ...activity }, isCurrent }));
}

test("identical activity titles keep their persisted source labels", () => {
  for (const [activity_kind, label] of [["daily_life", "日常生活"], ["interest_candidate", "兴趣计划"], ["interest_project", "兴趣项目"]]) {
    const html = render({ activity_kind, interest_enabled: true });
    assert.ok(html.includes(label));
    assert.ok(html.includes(base.title));
  }
});

test("old backend fields remain an unclassified activity without inferred interest", () => {
  const html = render({});
  assert.ok(html.includes("活动"));
  assert.ok(!html.includes("日常生活"));
  assert.ok(!html.includes("兴趣计划"));
  assert.ok(!html.includes("兴趣项目"));
  assert.ok(!html.includes("持续兴趣已开启"));
  assert.ok(!html.includes("持续兴趣已关闭"));
});

test("interest off pauses an unstarted candidate but leaves its committed result visible", () => {
  const html = render({ activity_kind: "interest_candidate", interest_enabled: false });
  assert.ok(html.includes("未开始步骤已暂停"));
  assert.ok(html.includes("已有结果保留"));
  assert.ok(html.includes("已有结果"));
  assert.ok(html.includes("已检查第一条路线"));
  assert.ok(!html.includes("步骤处理中"));
  assert.ok(!html.includes("待开始步骤"));
});

test("claimed interest off is processing and may settle without asserting provider dispatch or stop", () => {
  const html = render({ activity_kind: "interest_project", interest_enabled: false,
    current_step: { ...base.current_step, status: "claimed" } });
  assert.ok(html.includes("步骤处理中"));
  assert.ok(html.includes("已在处理的步骤可能收束"));
  assert.ok(!html.includes("请求已发出"));
  assert.ok(!html.includes("已停止"));
  assert.ok(!html.includes("未开始步骤已暂停"));
});

test("ordinary pending life continues to show its plan when interest is off", () => {
  const html = render({ activity_kind: "daily_life", interest_enabled: false });
  assert.ok(html.includes("待开始步骤"));
  assert.ok(!html.includes("暂停"));
  assert.ok(!html.includes("持续兴趣已关闭"));
});

test("interest off keeps old next-step content as paused arrangements rather than promised execution", () => {
  const html = render({ activity_kind: "interest_project", interest_enabled: false, current_step: null,
    next_step: { title: "比较第二条路线", plan_date: "2026-09-18" } });
  assert.ok(html.includes("保留的后续安排（已暂停）"));
  assert.ok(html.includes("比较第二条路线"));
  assert.ok(html.includes("已检查第一条路线"));
  assert.ok(!html.includes("后续计划"));
});

test("stale snapshots describe the old interest preference and explicitly leave current settings unknown", () => {
  for (const enabled of [false, true]) {
    const html = render({ activity_kind: "interest_project", interest_enabled: enabled }, false);
    assert.ok(html.includes("上次读取时，持续兴趣"));
    assert.ok(html.includes("当前设置待确认"));
  }
});

test("suppressed results never reveal their stored content", () => {
  const html = render({ latest_result: { summary: "hidden synthetic result", result_suppressed: true } });
  assert.ok(html.includes("不再展示内容"));
  assert.ok(html.includes("结果当前不可用"));
  assert.ok(!html.includes("用户遗忘"));
  assert.ok(!html.includes("hidden synthetic result"));
});
