import assert from "node:assert/strict";
import test from "node:test";

import {
  formatTaskTime,
  taskActionLabel,
  taskRefreshDelay,
  taskStatusLabel,
} from "../../../../app/features/tasks/taskCenterDomain.ts";


const task = (overrides = {}) => ({
  task_id: "task-1",
  task_type: "avatar",
  status: "queued",
  title: "昔涟的头像",
  role_id: 11,
  role_name: "昔涟",
  progress_percentage: 0,
  started_at_ms: Date.UTC(2026, 7, 10, 12, 0, 0),
  finished_at_ms: null,
  can_cancel: false,
  can_retry: false,
  destination: "/roles/11/edit",
  status_message: "等待处理",
  ...overrides,
});


test("task center domain maps normalized statuses to user-facing labels", () => {
  assert.equal(taskStatusLabel("queued"), "等待中");
  assert.equal(taskStatusLabel("working"), "进行中");
  assert.equal(taskStatusLabel("succeeded"), "已完成");
  assert.equal(taskStatusLabel("failed"), "未完成");
  assert.equal(taskStatusLabel("cancelled"), "已取消");
});


test("task actions prefer recovery operations and otherwise return to the owning page", () => {
  assert.equal(taskActionLabel(task({ can_cancel: true })), "取消任务");
  assert.equal(taskActionLabel(task({ can_retry: true })), "重新生成");
  assert.equal(taskActionLabel(task({ status: "failed", destination: "/memory" })), "前往恢复");
  assert.equal(taskActionLabel(task({ status: "succeeded" })), "查看详情");
  assert.equal(taskActionLabel(task({
    task_type: "chat_reply",
    status: "failed",
    destination: "/chat?role_id=11&failed_message_id=456",
  })), "前往恢复");
});

test("account task actions distinguish downloads, retries and withdrawal", () => {
  assert.equal(taskActionLabel(task({ task_type: "export_data", status: "succeeded", destination: null, download_url: "/api/account/data/tasks/27/download" })), "下载数据");
  assert.equal(taskActionLabel(task({ task_type: "export_data", status: "failed", can_retry: true })), "重试");
  assert.equal(taskActionLabel(task({ task_type: "delete_account", can_cancel: true })), "撤销注销");
  assert.equal(taskActionLabel(task({ task_type: "export_data", status: "cancelled", download_url: null })), "前往账号");
});

test("task times follow the saved display timezone even in a Los Angeles browser", () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = "America/Los_Angeles";
    const started = Date.UTC(2026, 9, 11, 1, 15, 0);
    assert.match(formatTaskTime(started, "Asia/Singapore"), /10\/11.*09:15/);
    assert.match(formatTaskTime(started, "America/Los_Angeles"), /10\/10.*18:15/);
    assert.equal(formatTaskTime(started, "invalid/zone"), formatTaskTime(started, "Asia/Shanghai"));
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});


test("polling runs only while the bounded report has active tasks", () => {
  assert.equal(taskRefreshDelay({ tasks: [], active_count: 0, failed_count: 0, has_more: false }), null);
  assert.equal(taskRefreshDelay({ tasks: [task()], active_count: 1, failed_count: 0, has_more: false }), 5000);
  assert.equal(taskRefreshDelay({ tasks: [task({ status: "failed" })], active_count: 0, failed_count: 1, has_more: false }), null);
});


test("task time formatting is fixed and does not expose invalid server values", () => {
  assert.notEqual(formatTaskTime(task().started_at_ms), "未知时间");
  assert.equal(formatTaskTime(null), "未知时间");
  assert.equal(formatTaskTime(Number.NaN), "未知时间");
});
