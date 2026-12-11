// 纯合成图谱材料；复用现有 HTTP/auth 合同，不读取数据库或真实账号。
import { createFixture, initialLineage, roleId } from "./memory-provenance.fixture.mjs";

const titles = [
  "雨后散步", "新学会的一首很短的歌", "在合成小镇图书馆遇见一只总在午后打盹的橘猫",
  "周末的计划", "一起练习把遥远的旅行拆成今天就能完成的一小步", "窗边绿植又长出了两片新叶",
  "纸飞机", "记得给合成天文台的朋友寄一张明信片", "为下次故事会准备了三种不同颜色的书签",
  "早餐", "把旧地图上的小路画成一颗星星", "合成海边的风把遮阳帽吹到了长椅下面",
  "星空", "第一次在合成山顶分清北斗和仙后座", "约定下次出门先看天气再决定带哪把伞",
  "手作", "把一枚蓝色纽扣缝回最喜欢的布袋", "新画的城市地图仍然少了一座桥和两条巷子",
  "午后", "试着用三个词描述合成花园里的气味", "这是一条较长的合成记忆标题用来检查换行和文字之间的空间",
  "听雨", "合成车站第三站台旁有一台老式饮水机", "完成小组拼图时发现最后一块一直在盒盖里",
  "彩虹", "练习在做决定之前把重要的理由说清楚", "给未来的自己写一封只有七句话的合成信",
  "晚风", "一起整理合成旅行清单里的轻重缓急", "记住小组里每个人最喜欢的三种水果和一个故事",
  "回家", "把今天的新发现留给下一次聊天", "合成纪念册的最后一页留给尚未发生的冒险",
];

export function createGraphPreviewFixture() {
  const base = createFixture();
  base.state.httpReads = [];
  base.state.records = titles.map((title, index) => ({
    id: index + 1, role_id: roleId, lineage_id: initialLineage,
    current_revision_id: `memory_revision:${index + 1}:1`,
    memory_type: index % 3 === 0 ? "short_term" : "long_term", title,
    summary: `合成摘要 ${index + 1}：${title}。`,
    content: `合成独立正文 ${index + 1}。这只用于验证图谱交互，不代表任何真实共同经历。\n`.repeat(index % 4 + 2),
    importance: 0.3 + (index % 7) * 0.1,
    tags: [`合成分组${Math.floor(index / 6) + 1}`, ...(index % 4 === 0 ? ["合成手作"] : [])],
    source_memory_ids: index > 0 && index % 3 === 0 ? [index] : [],
    source_history_ids: [], created_at: "2026-10-14T00:00:00Z",
  }));
  const expected = new Map();
  const pair = (a, b) => [a, b].sort((x, y) => x - y).join(":");
  for (const record of base.state.records) for (const source of record.source_memory_ids) expected.set(pair(record.id, source), "source");
  for (let a = 0; a < base.state.records.length; a++) for (let b = a + 1; b < base.state.records.length; b++) {
    const first = base.state.records[a], second = base.state.records[b];
    if (first.tags.some(tag => second.tags.includes(tag)) && !expected.has(pair(first.id, second.id))) expected.set(pair(first.id, second.id), "tag");
  }
  return {
    state: base.state,
    expectedEdges: [...expected].map(([key, kind]) => ({ key, kind })).sort((a, b) => a.key.localeCompare(b.key)),
    async handle(route) {
      const request = route.request(), path = new URL(request.url()).pathname;
      // 现有 API 的 system/config 等只读查询使用 POST；按实际只读入口区分业务写入。
      const readPaths = ["/api/auth/profile", "/api/system/config", "/api/role/list", "/api/role/detail",
        "/api/chat/unread-summary", "/api/chat/chapters", "/api/events/stream", "/api/memory/dashboard",
        "/api/proactive/preferences", "/api/tasks", "/api/chat/history", "/api/chat/active-reply", "/api/voice/settings"];
      if (request.method() !== "GET" && !readPaths.includes(path) && !/\/provenance(?:\/messages)?$/.test(path)) {
        base.state.writes.push({ method: request.method(), path });
        throw new Error(`unexpected fixture write ${request.method()} ${path}`);
      }
      base.state.httpReads.push({ method: request.method(), path });
      if (path === "/api/relationship/policy") return route.fulfill({ json: { code: 200, data: {
        stage: "acquaintance", relationship_summary: { text: "合成关系近况", source: "stage_fallback", is_fallback: true, warnings: [] },
        relationship_cognition: { sections: [], items: [] },
      } } });
      if (path === "/api/chat/active-reply") return route.fulfill({ json: { code: 200, data: {
        phase: "idle", job_id: null, role_id: roleId, chapter_id: 1, lineage_id: initialLineage,
        input_revision: null, part_count: 0, published_parts: 0, source_message_ids: [],
      } } });
      if (path === "/api/access/me") return route.fulfill({ json: { code: 200, data: {
        role: { id: 1, code: "user", name: "普通用户", level: 0, enabled: true, builtin: true },
        permissions: ["memories.view", "memories.manage", "diary.view", "chat.view", "roles.view"],
        menus: [], development_clock_enabled: false,
        group: { id: 1, code: "base", name: "基础组", enabled: true, builtin: true, package_id: 1,
          package_revision_id: 1, expires_at: null, limits: { daily_tokens: 0, daily_calls: 0, background_tokens: 0, background_calls: 0 } },
      } } });
      if (path === "/api/memory/dashboard") {
        base.state.requests.push(path);
        const long_term = base.state.records.filter(record => record.memory_type === "long_term");
        const short_term = base.state.records.filter(record => record.memory_type === "short_term");
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
          code: 200, msg: "synthetic graph fixture", data: { long_term, short_term, diary: [], persona: {}, relationship_state: {},
            stats: { long_term_count: long_term.length, short_term_count: short_term.length, diary_count: 0 } },
        }) });
      }
      return base.handle(route);
    },
  };
}
