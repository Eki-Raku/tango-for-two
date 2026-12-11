// 正常应用壳的纯合成只读 HTTP fixture；不接触真实账号或业务后端。
import assert from "node:assert/strict";
import { fixtureSchedule } from "./current-day-schedule.data.ts";

// Vite 将回环后端改写为当前页面地址。该夹具单独拦截请求，需要固定合成域名。
export const backend = "https://schedule-fixture.invalid";
export const roleId = 999;
export function createFixture() {
  const state = { requests: [], blocked: [] };
  const profile = { user_id: "isolated-schedule-account", user_name: "合成日程验收账号", role: "user",
    permissions: ["app.chat"], is_active: true, account_status: "active",
    user_timezone: "Asia/Singapore", display_timezone: "Asia/Singapore" };
  const json = (route, data) => route.fulfill({ status: 200, contentType: "application/json",
    body: JSON.stringify({ code: 200, msg: "isolated schedule fixture", data }) });
  async function handle(route) {
    const url = new URL(route.request().url()), path = url.pathname, method = route.request().method();
    state.requests.push({ path, method });
    const readPost = method === "POST" && ["/api/system/config", "/api/role/detail"].includes(path);
    if (method !== "GET" && !readPost) { state.blocked.push({ path, method }); return route.abort(); }
    if (readPost) assert.deepEqual(route.request().postDataJSON(), path === "/api/system/config" ? {} : { role_id: roleId });
    if (url.searchParams.has("role_id")) assert.equal(Number(url.searchParams.get("role_id")), roleId);
    if (path === "/api/auth/profile") return json(route, profile);
    if (path === "/api/system/config") return json(route, { role_id: roleId, role_name: "合成日程角色", companion_name: "你", theme: "light" });
    if (path === "/api/access/me") return json(route, { permissions: ["events.view", "chat.view", "roles.view"], menus: [] });
    if (path === "/api/role/list") return json(route, [{ role_id: roleId, role_name: "合成日程角色" }]);
    if (path === "/api/role/detail") return json(route, { role_id: roleId, role_name: "合成日程角色", event_deltas: [], base_point: {} });
    if (path === "/api/chat/unread-summary") return json(route, [{ role_id: roleId, chapter_id: 1, lineage_id: "isolated-schedule-world", unread_count: 0 }]);
    if (path === "/api/chat/chapters") return json(route, { active_chapter_id: 1, items: [{ id: 1, role_id: roleId,
      lineage_id: "isolated-schedule-world", status: "active", is_active: true, title: "合成世界" }] });
    if (path === "/api/events/stream") return route.fulfill({ status: 200, contentType: "text/event-stream", body: "event: connected\ndata: {}\n\n" });
    if (path === "/api/proactive/preferences") return json(route, { enabled: false });
    if (path === "/api/notifications/privacy") return json(route, { push_preview_level: "off" });
    if (path === "/api/proactive/status") return json(route, { role_id: roleId, kind: "idle", status: "idle", label: "空闲" });
    if (path === `/api/character/${roleId}/life-snapshot`) return json(route, null);
    if (path === "/api/tasks") return json(route, { tasks: [] });
    if (path === "/api/chat/history") return json(route, []);
    if (path === "/api/voice/settings") return json(route, { configured: false });
    if (path === "/api/schedule/today") return json(route, fixtureSchedule(3, { role_id: roleId }));
    if (path === "/api/schedule/calendar") {
      const month = url.searchParams.get("month");
      return json(route, { role_id: roleId, month, today: "2026-10-10", timezone_name: "Asia/Shanghai",
        status: "ready", generation_version: 1, current_phase: null, days: [{ date: "2026-10-10", entries: [{
          id: 1, entry_key: "isolated-reading", entry_kind: "calendar_event", title: "合成月度读书计划",
          start_date: "2026-10-10", end_date: "2026-10-10", start_time: "13:00", end_time: "14:00",
          activity_type: "study", constraint_level: "soft", status: "confirmed", calendar_ref: "isolated-reading", note: "纯合成安排",
        }] }] });
    }
    state.blocked.push({ path, method });
    return route.abort();
  }
  return { state, handle };
}
