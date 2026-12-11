// 只用于正常本地页面的合成 HTTP 数据，不含真实账号、消息或模型调用。
export const roleId = 100001;
export const accountId = "isolated-memory-browser-account";
export const initialLineage = "isolated-memory-world-a";
export function createFixture() {
  const state = { lineage: initialLineage, empty: false, sourceEmpty: false, failure: null, pending: [], delay: false, writes: [], requests: [] };
  state.records = Array.from({ length: 12 }, (_, index) => ({
    id: index + 1, role_id: roleId, lineage_id: initialLineage, current_revision_id: `memory_revision:${index + 1}:1`,
    memory_type: "long_term", title: `相同前缀的隔离记忆标题，需要读到不同结尾：第${index + 1}条`,
    summary: `相同前缀的隔离记忆标题，需要读到不同结尾：第${index + 1}条`,
    content: "纯合成记忆正文。\n".repeat(35) + "隔离正文末尾。", importance: 0.6,
    tags: ["possession", "unknown_tag"], source_history_ids: Array.from({ length: 13 }, (_, index) => index + 1), created_at: "2026-10-10T00:00:00Z",
  }));
  const profile = { user_id: accountId, user_name: "隔离记忆验收账号", role: "user", permissions: ["app.chat"],
    is_active: true, account_status: "active", user_timezone: "Asia/Singapore", display_timezone: "Asia/Singapore" };
  const json = (route, data, status = 200) => route.fulfill({ status, contentType: "application/json",
    body: JSON.stringify({ code: status, msg: "isolated fixture", data }) });
  async function handle(route) {
    const url = new URL(route.request().url()), path = url.pathname;
    state.requests.push(path);
    if (path === "/api/auth/profile") return json(route, profile);
    if (path === "/api/access/me") return json(route, { permissions: [
      "chat.view", "events.view", "roles.view", "memories.view", "memories.manage", "diary.view",
    ], menus: [] });
    if (path === "/api/system/config") return json(route, { role_id: roleId, role_name: "隔离记忆验收角色", companion_name: "你", theme: "light" });
    if (path === "/api/role/list") return json(route, [{ role_id: roleId, role_name: "隔离记忆验收角色" }]);
    if (path === "/api/role/detail") return json(route, { role_id: roleId, role_name: "隔离记忆验收角色", event_deltas: [], base_point: {} });
    if (path === "/api/chat/unread-summary") return json(route, [{ role_id: roleId, chapter_id: 1, lineage_id: state.lineage, unread_count: 0 }]);
    if (path === "/api/chat/chapters") return json(route, { active_chapter_id: 1, items: [{ id: 1, role_id: roleId, lineage_id: state.lineage, status: "active", is_active: true, title: "隔离世界" }] });
    if (path === "/api/events/stream") return route.fulfill({ status: 200, contentType: "text/event-stream", body: "event: connected\ndata: {}\n\n" });
    if (path === "/api/memory/dashboard") {
      const visible = state.empty ? [] : state.records.filter(record => !record.metadata?.continuity_hidden && !record.metadata?.user_marked_incorrect);
      return json(route, { long_term: visible, short_term: [], diary: [], persona: {}, relationship_state: {},
        stats: { long_term_count: visible.length, short_term_count: 0, diary_count: 0 } });
    }
    if (/\/provenance$/.test(path)) return json(route, { source_summary: { conversation_sources: state.sourceEmpty ? [] : Array.from({ length: 13 }, () => ({ kind: "conversation", label: "匿名旧摘要" })), memory_sources: [] }, audits: [] });
    if (/\/provenance\/messages$/.test(path)) {
      const respond = () => {
        if (state.failure) return json(route, null, state.failure);
        if (state.sourceEmpty) return json(route, { snapshot: "isolated-empty-source", items: [], has_more: false, next_after_id: null, empty_reason: "no_declared_sources" });
        const after = Number(url.searchParams.get("after_id") || 0);
        return json(route, { snapshot: "isolated-source-page", has_more: !after, next_after_id: after ? null : 10, empty_reason: null,
          items: Array.from({ length: after ? 3 : 10 }, (_, index) => {
            const id = after + index + 1;
            return { id, speaker: id % 2 ? "你" : "隔离记忆验收角色", role: id % 2 ? "user" : "assistant",
              timestamp: id === 1 ? null : 1700000000 + id, excerpt: `隔离来源摘录 ${id}`, content: `隔离来源原文 ${id}。` + "纯合成原文。".repeat(60) };
          }) });
      };
      if (state.delay) { state.pending.push(respond); return; }
      return respond();
    }
    if (path === "/api/memory/entry-action") {
      const payload = route.request().postDataJSON();
      const flag = { mark_important: "user_marked_important", prohibit_proactive: "proactive_source_forbidden",
        mark_incorrect: "user_marked_incorrect", hide_from_continuity: "continuity_hidden" }[payload.action];
      if (!flag) throw new Error(`unhandled test action ${payload.action}`);
      const record = state.records.find(record => record.id === payload.id);
      record.metadata = { ...record.metadata, [flag]: payload.enabled };
      state.writes.push(payload);
      return json(route, record);
    }
    if (path === "/api/memory/update-entry") {
      const payload = route.request().postDataJSON();
      state.writes.push(payload);
      state.records = state.records.map(record => record.id === payload.id ? { ...record, ...payload, current_revision_id: `memory_revision:${record.id}:2` } : record);
      return json(route, state.records.find(record => record.id === payload.id));
    }
    if (path === "/api/proactive/preferences") return json(route, { enabled: false });
    if (path === "/api/tasks") return json(route, { tasks: [] });
    if (path === "/api/chat/history") return json(route, []);
    if (path === "/api/voice/settings") return json(route, { configured: false });
    if (route.request().method() !== "GET") throw new Error(`unexpected fixture write ${path}`);
    return json(route, {});
  }
  return { state, handle };
}
