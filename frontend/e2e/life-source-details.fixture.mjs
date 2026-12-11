import { createFixture, roleId } from "./memory-provenance.fixture.mjs";

/** 仅在 HTTP 边界提供已保存的合成资料；实际页面和来源面板自行发起读取。 */
export function createLifeSourceFixture() {
  const base = createFixture();
  const state = Object.assign(base.state, { mode: "available", materialReads: [], materialPending: [], materialDelay: false });
  const record = { ...state.records[0], title: "合成阳台生活记录", summary: "合成阳台生活记录", memory_type: "short_term", tags: ["life", "solo"],
    source_history_ids: [], source_memory_ids: [101, 102, 103], metadata: { subject: "role", life_activity: { activity_key: "synthetic-balcony", node_id: 100 } } };
  state.records = [record];
  const json = (route, data, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ code: status, msg: "synthetic", data }) });
  return { state, async handle(route) {
    const url = new URL(route.request().url()), path = url.pathname;
    if (path.endsWith("/provenance/memories")) {
      state.materialReads.push(Object.fromEntries(url.searchParams));
      const mode = state.mode;
      const respond = () => {
        if (["503", "404", "409"].includes(mode)) return json(route, null, Number(mode));
        const after = Number(url.searchParams.get("after_index") || 0);
        const empty = ["empty", "unverifiable"].includes(mode);
        return json(route, { snapshot: "synthetic-material-snapshot", has_more: !empty && !after,
          next_after_index: !empty && !after ? 2 : null,
          empty_reason: empty ? { empty: "no_declared_sources", unverifiable: "unverifiable_source_snapshot" }[mode] : null,
          items: empty ? [] : after ? [{ source_index: 3, status: "unavailable", reason: "source_changed" }] : [
            { source_index: 1, status: "available", reason: null, id: 101, revision_id: "frozen-101", memory_type: "long_term",
              title: "合成冻结资料标题", excerpt: "合成冻结资料摘录", content: "合成冻结资料完整正文。".repeat(30), occurred_at: null },
            { source_index: 2, status: "unavailable", reason: "source_expired" },
          ] });
      };
      if (state.materialDelay) { state.materialPending.push(respond); return; }
      return respond();
    }
    if (path === `/api/memory/entry/${record.id}/location` && url.searchParams.get("role_id") === String(roleId)) {
      return json(route, { record, diary_date: null });
    }
    if (path.endsWith("/provenance")) return json(route, { source_summary: { conversation_sources: [], memory_sources: [1, 2, 3].map(() => ({ kind: "memory", label: "匿名资料" })) }, audits: [] });
    if (path === "/api/memory/dashboard") return json(route, { long_term: [], short_term: state.records, diary: [], persona: {}, relationship_state: {}, stats: { long_term_count: 0, short_term_count: 1, diary_count: 0 } });
    if (path === "/api/relationship/policy") return json(route, { role_id: roleId, relationship_summary: { text: "合成关系脉络" }, relationship_cognition: {} });
    if (path === `/api/character/${roleId}/bond`) return json(route, null);
    if (path === "/api/chat/active-reply") return json(route, null);
    if (path === "/api/role/life") return json(route, null);
    return base.handle(route);
  } };
}
