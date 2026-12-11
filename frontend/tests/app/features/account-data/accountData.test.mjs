import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { latestAccountTasks } from "../../../../app/lib/api/account-data.ts";

const read = path => readFileSync(new URL(`../../../../app/${path}`, import.meta.url), "utf8");
const task = (task_id, op, status, extra = {}) => ({
  task_id, op, status, confirmed_at: null, scheduled_for: null, expires_at: null,
  can_cancel: false, can_retry: false, download_url: null, error_code: null, ...extra,
});

test("latest tasks skip previews, superseded and cancelled rows", () => {
  const { exportTask, closureTask } = latestAccountTasks([
    task("p", "export_data", "previewed"),
    task("c", "delete_account", "cancelled"),
    task("e", "export_data", "ready", { download_url: "/api/account/data/tasks/e/download" }),
    task("d", "delete_account", "pending", { can_cancel: true }),
  ]);
  assert.equal(exportTask?.task_id, "e");
  assert.equal(closureTask?.task_id, "d");
});

test("finished or expired closure is not offered for cancellation", () => {
  assert.equal(latestAccountTasks([task("d", "delete_account", "completed")]).closureTask, null);
  assert.equal(latestAccountTasks([]).exportTask, null);
});

test("closing accounts stop before access control and realtime", () => {
  const layout = read("components/layout/MainLayout.tsx");
  const gate = layout.indexOf('user.account_status === "closing"');
  assert.ok(gate > 0 && gate < layout.indexOf("<AccessProvider>"));
});

test("account closure requires acknowledgement and an identity verification challenge", () => {
  const section = read("pages/Profile/ProfileDataSection.tsx");
  assert.match(section, /confirmDisabled=\{!understood \|\| !closurePreview \|\|/);
  assert.match(section, /data\.requestClosureCode\(\)/);
  assert.match(read("lib/error-messages.ts"), /"AUTH-1016"/);
});
