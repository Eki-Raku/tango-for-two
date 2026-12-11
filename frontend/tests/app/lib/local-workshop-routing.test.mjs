import assert from "node:assert/strict";
import test from "node:test";
import { resolveLocalChatRequest, resolveLocalWorkshopRequest } from "../../../app/lib/api/local-chat.ts";

test("native workshop routes map established methods and task IDs to IPC", () => {
  const path = "/character/workshop";
  const payload = { name: "验收角色" };
  const taskId = "a".repeat(32);
  const task = `${path}/tasks/${taskId}`;

  assert.deepEqual(resolveLocalWorkshopRequest("POST", `${path}/create`, payload),
    { operation: "workshop_create", payload });
  assert.deepEqual(resolveLocalWorkshopRequest("POST", `${path}/profile-candidates/start`, payload),
    { operation: "workshop_profile_start", payload });
  assert.deepEqual(resolveLocalWorkshopRequest("POST", `${path}/memory-candidates/start`, payload),
    { operation: "workshop_memory_start", payload });
  for (const [method, suffix, operation] of [
    ["GET", "", "workshop_task"],
    ["POST", "/cancel", "workshop_cancel"],
    ["POST", "/skip-search", "workshop_skip_search"],
  ]) {
    assert.deepEqual(resolveLocalWorkshopRequest(method, task + suffix),
      { operation, payload: { task_id: taskId } });
  }
  assert.equal(resolveLocalWorkshopRequest("GET", task + "/cancel"), null);
  assert.equal(resolveLocalWorkshopRequest("GET", task + "%2Fcancel"), null);
});

test("native task-center recovery reads the owned workshop task via IPC", () => {
  const taskId = "b".repeat(32);
  const path = `/tasks/workshop/${taskId}/recovery`;
  assert.deepEqual(resolveLocalChatRequest("GET", path), {
    operation: "workshop_recovery", payload: { task_id: taskId },
  });
  assert.equal(resolveLocalChatRequest("POST", path), null);
  assert.equal(resolveLocalChatRequest("GET", `/tasks/workshop/${taskId}%2Fchild/recovery`), null);
  assert.deepEqual(resolveLocalChatRequest("GET", `${path}?restore_candidates=1`), {
    operation: "workshop_recovery", payload: { task_id: taskId, restore_candidates: true },
  });
});

test("native task-center actions retain the report cursor and send only the selected task ID", () => {
  const taskId = "c".repeat(32);
  const cursor = "workshop:1794652041000:workshop:8";
  const list = `/tasks?${new URLSearchParams({ task_type: "workshop", cursor })}`;
  assert.deepEqual(resolveLocalChatRequest("GET", list), {
    operation: "task_report", payload: { task_type: "workshop", cursor },
  });
  const actions = [
    [`/tasks/workshop/${taskId}/cancel`, "workshop_cancel_from_tasks"],
    [`/tasks/avatar/${taskId}/retry`, "workshop_avatar_retry"],
  ];
  for (const [path, operation] of actions) {
    assert.deepEqual(resolveLocalChatRequest("POST", path, { owner_user_id: "other" }), {
      operation, payload: { task_id: taskId },
    });
    assert.equal(resolveLocalChatRequest("GET", path), null);
    assert.equal(resolveLocalChatRequest("POST", path.replace(taskId, taskId + "%2Fother")), null);
  }
});
