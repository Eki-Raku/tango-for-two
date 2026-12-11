import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveLocalChatRequest } from "../../../app/lib/api/local-chat.ts";

test("native schedule reads use the local account-scoped operations", () => {
  assert.deepEqual(resolveLocalChatRequest("GET", "/character/42/life-snapshot"), {
    operation: "life_snapshot", payload: { role_id: 42 },
  });
  assert.deepEqual(resolveLocalChatRequest("GET", "/schedule/today?role_id=42"), {
    operation: "schedule_today", payload: { role_id: 42, date: null, month: null },
  });
  assert.deepEqual(resolveLocalChatRequest("GET", "/schedule/day?role_id=42&date=2026-11-14"), {
    operation: "schedule_day", payload: { role_id: 42, date: "2026-11-14", month: null },
  });
  assert.deepEqual(resolveLocalChatRequest("GET", "/schedule/calendar?role_id=42&month=2026-11"), {
    operation: "schedule_month", payload: { role_id: 42, date: null, month: "2026-11" },
  });
  assert.deepEqual(resolveLocalChatRequest("POST", "/schedule/today/ensure", { role_id: 42 }), {
    operation: "schedule_ensure", payload: { role_id: 42 },
  });
});
