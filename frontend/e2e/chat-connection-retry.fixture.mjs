// 只用于本地 /chat 连接失败与重试验收的合成 HTTP 数据，不含真实账号、消息或模型调用。
export const roleId = 200001;
export const accountId = "isolated-chat-retry-account";
export const roleName = "隔离重试验收角色";
export const lineage = "isolated-chat-world";

/**
 * failProfile 为真时断开 profile 请求，用来复现整壳「无法连接服务」。
 * @param {{failProfile?: boolean, historyRows?: {id: number, chapter_id: number, role: string, message: string, timestamp: number, client_operation_id?: string}[], unavailableQuote?: number}} [options]
 */
export function createChatRetryFixture({ failProfile = true, historyRows, unavailableQuote } = {}) {
  const state = { failProfile, profileCalls: 0, historyCalls: 0, historyQueries: [], sends: [], rejectedQuotes: [], liveFrames: [], requests: [] };
  const profile = { user_id: accountId, user_name: "隔离重试验收账号", role: "user", permissions: ["app.chat"],
    is_active: true, account_status: "active", user_timezone: "Asia/Shanghai", display_timezone: "Asia/Shanghai" };
  const history = historyRows ?? [
    { id: 1, chapter_id: 1, role: "user", message: "隔离历史提问一", timestamp: 1700000001 },
    { id: 2, chapter_id: 1, role: "assistant", message: "隔离历史回答一", timestamp: 1700000002 },
    { id: 3, chapter_id: 1, role: "user", message: "隔离历史提问二", timestamp: 1700000003 },
  ];
  const json = (route, data, status = 200) => route.fulfill({ status, contentType: "application/json",
    body: JSON.stringify({ code: status, msg: "isolated fixture", data }) });
  async function handle(route) {
    const path = new URL(route.request().url()).pathname;
    state.requests.push(path);
    if (path === "/api/auth/profile") {
      state.profileCalls += 1;
      // 现场是网络层失败（连接被拒），所以用 abort 复现，而不是伪造一个 503 JSON。
      return state.failProfile ? route.abort("connectionrefused") : json(route, profile);
    }
    if (path === "/api/system/config") return json(route, { role_id: roleId, role_name: roleName, companion_name: "你", theme: "light" });
    if (path === "/api/access/me") return json(route, {
      permissions: ["chat.view", "chat.send", "events.view", "memories.view", "roles.view", "capabilities.view", "tasks.view", "settings.view", "profile.view"],
      menus: [],
    });
    if (path === "/api/role/list") return json(route, [{ role_id: roleId, role_name: roleName }]);
    if (path === "/api/role/detail") return json(route, { role_id: roleId, role_name: roleName, event_deltas: [], base_point: {} });
    if (path === "/api/chat/unread-summary") return json(route, [{ role_id: roleId, chapter_id: 1, lineage_id: lineage, unread_count: 0 }]);
    if (path === "/api/chat/chapters") return json(route, { active_chapter_id: 1, items: [{ id: 1, role_id: roleId, lineage_id: lineage, status: "active", is_active: true, title: "隔离世界" }] });
    if (path === "/api/chat/history") {
      state.historyCalls += 1;
      const query = route.request().postDataJSON();
      state.historyQueries.push(query);
      const { before_id, after_id, limit = 20 } = query;
      const matches = history.filter(row => (!before_id || row.id < before_id) && (!after_id || row.id > after_id));
      return json(route, after_id ? matches.slice(0, limit) : matches.slice(-limit));
    }
    if (path === "/api/chat/send") {
      const send = route.request().postDataJSON();
      if (unavailableQuote !== undefined && send.reply_to_id === unavailableQuote) {
        state.rejectedQuotes.push(send);
        return json(route, { error_code: "CHAT-3010" }, 409);
      }
      state.sends.push(send);
      const id = (history.at(-1)?.id ?? 0) + 1;
      history.push({ id, chapter_id: 1, role: "user", message: send.user_input,
        client_operation_id: send.client_operation_id, timestamp: 1700000000 + id });
      return json(route, { phase: "queued", job_id: id, user_message_id: id, chapter_id: 1, role_id: roleId,
        source_message_ids: [id], generation_due_at: 0, reply_pending: false });
    }
    if (path === "/api/events/stream") return route.fulfill({ status: 200, contentType: "text/event-stream",
      body: "event: connected\ndata: {}\n\n" + state.liveFrames.map(frame =>
        `id: ${frame.event_id}\nevent: ${frame.event_type}\ndata: ${JSON.stringify(frame)}\n\n`).join("") });
    if (path === "/api/proactive/preferences") return json(route, { enabled: false });
    if (path === "/api/tasks") return json(route, { tasks: [] });
    if (path === "/api/voice/settings") return json(route, { configured: false });
    if (path === "/api/memory/dashboard") return json(route, { long_term: [], short_term: [], diary: [], persona: {}, relationship_state: {}, stats: { long_term_count: 0, short_term_count: 0, diary_count: 0 } });
    if (/^\/api\/character\/\d+\/bond$/.test(path)) return json(route, { valence: 0.1, arousal: 0.1, control: 0.5, trust: 0.4, distance: 0.5,
      boundary: 0.5, stage: "acquaintance", relationship_track: "companion", allow_intimate_relationship: false,
      total_messages: 3, first_met_at: 1700000000, last_active_at: 1700000003, last_updated_at: 1700000003 });
    if (path === "/api/relationship/policy") return json(route, { stage: "acquaintance",
      relationship_track: { type: "companion", source: "fallback", locked: false, warnings: [] }, source: "fallback",
      expression_boundary: {}, memory_depth: {}, proactive_boundary: {}, event_plan_event_types: [], warnings: [],
      relationship_summary: { text: "隔离关系近况：你们已经认识一段时间。", source: "stage_fallback", is_fallback: true, warnings: [] },
      relationship_cognition: { sections: [], items: [] } });
    if (path === "/api/proactive/status") return json(route, { role_id: roleId, kind: "idle", status: "idle", label: "空闲" });
    if (path === "/api/features/availability") return json(route, { schema_version: 1, features: {} });
    if (path === "/api/chat/read-cursor") return json(route, { role_id: roleId, chapter_id: 1, lineage_id: lineage, last_read_history_id: 3 });
    if (path === "/api/chat/active-reply") return json(route, { phase: "idle", job_id: null, role_id: roleId, chapter_id: 1,
      lineage_id: lineage, input_revision: null, part_count: 0, published_parts: 0, source_message_ids: [] });
    if (path === "/api/chat/typing") return json(route, { accepted: true });
    if (path === "/api/chat/stop") return json(route, { phase: "idle", job_id: null, role_id: roleId, chapter_id: 1, stopped_parts: 0, cancelled: false });
    return json(route, {});
  }
  return { state, handle };
}
