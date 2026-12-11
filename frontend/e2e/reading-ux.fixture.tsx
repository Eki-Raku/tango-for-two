import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router";
import { PageHeader } from "../app/components/ui/page-header";
import { T2Button } from "../app/components/ui/t2-button";
import { RelationshipStatusSheet } from "../app/components/chat/RelationshipStatusSheet";
import { AccessProvider } from "../app/features/access/AccessProvider";
import { AppConfigProvider } from "../app/hooks/useAppConfig";
import { setStoredAuthTokens } from "../app/lib/auth-tokens";
import { loadRuntimeConfig } from "../app/lib/runtime-config";
import { useAuthStore } from "../app/stores/authStore";
import { MemoryGraphCanvasView } from "../app/features/memory/MemoryGraphCanvasView";
import { useMemoryGraphCanvasController } from "../app/features/memory/useMemoryGraphCanvasController";
import { ChatSearchCalendar } from "../app/components/chat/ChatSearchCalendar";
import { chatApi } from "../app/lib/api/chat";
import { calendarDate } from "../app/lib/civil-date";
import { DiaryReadingView } from "../app/pages/Diary/DiaryReadingView";
import { useDiaryStore } from "../app/stores/diaryStore";
import { memoryApi, proactiveApi, relationshipApi, type MemoryRecord, type MemoryProvenance } from "../app/lib/api";
import "../app/app.css";

// 独立合成组件夹具：不读取用户会话、不连接后端、不调用任何模型。
const sourceCounts = new Map<number, number>();
const sources: { id: number; role: number; finish: (count: number | null) => void }[] = [];
const diaries: { id: number; finish: (content: string | null) => void }[] = [];
const writes: unknown[] = [];
const controls: {
  sources: typeof sources;
  diaries: typeof diaries;
  writes: typeof writes;
  selectMemory?: (id: number | null) => void;
  emptyMemory?: () => void;
  loadingMemory?: (value: boolean) => void;
  selectDate?: (date: string) => void;
  invalidateDiary?: () => void;
  surface?: (surface: string) => void;
  switchRole?: () => void;
} = { sources, diaries, writes };
declare global {
  interface Window { reading: typeof controls }
}
window.reading = controls;
window.fetch = async input => {
  const { pathname } = new URL(String(input), location.origin);
  if (pathname === "/t2-config.json") return Response.json({ backendPath: "https://isolated-reading.invalid" });
  if (pathname === "/api/access/me") return Response.json({ code: 200, data: {
    permissions: ["memories.view", "memories.manage", "diary.view", "capabilities.view"], menus: [],
  } });
  throw new Error(`合成夹具缺少接口 ${pathname}`);
};
await loadRuntimeConfig();
setStoredAuthTokens({ accessToken: "reading-fixture", sessionId: "reading-session" }, "https://isolated-reading.invalid");
useAuthStore.setState({ user: { user_id: "reading-fixture" } as never, accessToken: "reading-fixture" });
memoryApi.fetchDiaryReader = (role, options = {}) => {
  const date = options.date || "2026-10-18";
  const result = (content: string | null) => ({ role_id: role, lineage_id: null,
    month: options.month || date.slice(0, 7), selected_date: date, entry_dates: ["2026-10-16", "2026-10-17"],
    latest_date: "2026-10-17", selected_entry: content === null ? null : { id: role * 100 + Number(date.slice(-2)), memory_type: "diary" as const, content },
    diary_context: { local_date: "2026-10-18", timezone_name: "Asia/Shanghai", invalidated_dates: [] } });
  if (!["2026-10-16", "2026-10-17"].includes(date)) return Promise.resolve(result(null));
  return new Promise((resolve, reject) => diaries.push({ id: role * 100 + Number(date.slice(-2)),
    finish: content => content === null ? reject(new Error("合成读取失败")) : resolve(result(content)) }));
};
relationshipApi.fetchAggregate = async () => ({ valence: 0.25, arousal: 0.55, control: 0.78,
  trust: 0.25, distance: 0.65, boundary: 0.75, stage: "stranger", relationship_track: "companion",
  allow_intimate_relationship: false, total_messages: 0, first_met_at: null, last_active_at: null, last_updated_at: null });
proactiveApi.fetchPreferences = async () => ({ enabled: false } as never);
memoryApi.getProvenanceMessages = async (id: number) => ({
  snapshot: "isolated-reading-source", has_more: false, next_after_id: null,
  empty_reason: sourceCounts.get(id) ? null : "no_declared_sources",
  items: Array.from({ length: sourceCounts.get(id) || 0 }, (_, index) => ({ id: id * 100 + index, speaker: "隔离角色",
    role: "assistant" as const, timestamp: null, excerpt: "隔离来源摘录", content: "隔离来源原文" })),
});
const makeMemories = (role: number): MemoryRecord[] => [
  { id: role * 100 + 1, role_id: role, lineage_id: `fixture-world-${role}`, current_revision_id: `fixture-revision-${role}-1`, memory_type: "long_term", title: `合成角色${role}长记忆`, content: "合成长正文。\n".repeat(180) + "正文末尾",
    summary: "不能替代完整正文的摘要", tags: ["workshop", "trait", "自定义"], importance: 0.7 },
  { id: role * 100 + 2, role_id: role, lineage_id: `fixture-world-${role}`, current_revision_id: `fixture-revision-${role}-2`, memory_type: "short_term", title: `合成角色${role}短记忆`, summary: `合成角色${role}短记忆`, content: "合成短正文", tags: ["world", "memory"], importance: 0.5 },
];

function MemoryFixture({ role }: { role: number }) {
  const [records, setRecords] = useState(() => makeMemories(role));
  const [loading, setLoading] = useState(false);
  const longTerm = useMemo(() => records.filter(record => record.memory_type === "long_term"), [records]);
  const shortTerm = useMemo(() => records.filter(record => record.memory_type === "short_term"), [records]);
  const scope = useMemoryGraphCanvasController({ longTerm, shortTerm, loading,
    onLoadProvenance: (id) => new Promise<MemoryProvenance>((resolve, reject) => {
      sources.push({ id, role, finish: count => { if (count !== null) sourceCounts.set(id, count); return count === null ? reject(new Error("合成来源失败")) : resolve({
        source_summary: { conversation_sources: Array.from({ length: count }, () => ({ kind: "conversation", label: "合成对话" })), memory_sources: [] }, audits: [],
      }); } });
    }),
    onUpdate: async (id, payload) => { writes.push({ id, role, payload }); setRecords(previous => previous.map(record => record.id === id ? { ...record, ...payload } : record)); },
    onForget: async (id) => { writes.push({ forget: id, role }); setRecords(previous => previous.filter(record => record.id !== id)); },
    onSetMemoryAction: async (id, action, enabled) => { writes.push({ id, role, action, enabled }); },
  });
  Object.assign(controls, { selectMemory: scope.selectMemoryNode, emptyMemory: () => setRecords([]), loadingMemory: setLoading });
  return <div className="memory-page page-shell flex h-full min-h-0 flex-col pb-2">
    <PageHeader title="记忆" className="mb-3 shrink-0" action={<p>合成角色{role} · 当前角色</p>} />
    <MemoryGraphCanvasView scope={scope} />
  </div>;
}

function DiaryFixture({ role }: { role: number }) {
  const [date, setDate] = useState("2026-10-18");
  const [month, setMonth] = useState<Date>(calendarDate("2026-10-18"));
  const [invalidated, setInvalidated] = useState(false);
  const [entries] = useState<MemoryRecord[]>([
    { id: role * 100 + 17, memory_type: "diary", title: "2026-10-17", content: "合成索引一" },
    { id: role * 100 + 16, memory_type: "diary", title: "2026-10-16", content: "合成索引二" },
  ]);
  const entry = entries.find(record => record.title === date) || null;
  const state = useDiaryStore();
  useEffect(() => { void state.loadDiaries(role, false, { date, month: `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, "0")}` }); }, [role, date, month]);
  const current = state.reader?.role_id === role && state.reader.selected_date === date ? state.reader : null;
  const content = { fullContent: current?.selected_entry?.content || "", fetching: state.loading || state.refreshing,
    contentError: state.error?.message || "" };
  Object.assign(controls, { selectDate: setDate, invalidateDiary: () => setInvalidated(true) });
  return <div className="diary-page t2-diary page-shell flex h-full min-h-0 flex-col overflow-y-auto pb-6 lg:overflow-hidden">
    <span className="text-sm">合成角色{role}</span>
    <section className="min-h-0 lg:flex-1">
      <DiaryReadingView selectedDate={date} todayDate="2026-10-18" timezoneName="Asia/Shanghai" latestDate="2026-10-17" calendarLoading={state.refreshing} onRetry={() => void state.loadDiaries(role)} entryDateKeys={entries.map(record => record.title!)}
        month={month} onMonthChange={setMonth} onSelectDate={setDate} hasEntry={Boolean(entry)} invalidated={invalidated && !entry}
        {...content} generating={false} loading={false} onRebuild={() => { writes.push({ date, role, rebuild: true }); }} />
    </section>
  </div>;
}

function Location() {
  return <output aria-label="夹具链接目标">{useLocation().pathname}{useLocation().search}</output>;
}

chatApi.historyCalendar = async (_role, month) => ({
  days: month === "2011-12" ? [{ date: "2011-12-30", count: 2, first_message_id: 731 }] : [],
});

function ChatCalendarFixture() {
  const [open, setOpen] = useState(true);
  const [selected, setSelected] = useState<number>();
  return <><ChatSearchCalendar open={open} onOpenChange={setOpen} roleId={1}
    sessionId="reading-session" displayTimezone="Asia/Shanghai" onPick={async id => setSelected(id)} />
    <output aria-label="定位消息">{selected}</output></>;
}

function Fixture() {
  const [surface, setSurface] = useState(new URLSearchParams(location.search).get("surface") || "memory");
  const [role, setRole] = useState(1);
  Object.assign(controls, { surface: setSurface, switchRole: () => setRole(value => value === 1 ? 2 : 1) });
  return <MemoryRouter><AppConfigProvider sessionKey="reading-session"><AccessProvider><div style={{ height: "100dvh", display: "flex", flexDirection: "column", paddingTop: 40 }}>
    <div className="absolute inset-x-0 top-0 flex h-10 items-center gap-2 px-4 text-[12px]">
      <span>隔离合成技术夹具</span><T2Button size="sm" variant="ghost" onClick={() => setRole(value => value === 1 ? 2 : 1)}>切换合成角色</T2Button>
    </div>
    <main className="min-h-0 flex-1">
      {surface === "chat-calendar" ? <ChatCalendarFixture /> : surface === "memory" ? <MemoryFixture key={role} role={role} /> : surface === "diary" ? <DiaryFixture key={role} role={role} /> : <>
        <RelationshipStatusSheet enabled roleId={role} roleName={`合成角色${role}`} />
        <Location />
      </>}
    </main>
  </div></AccessProvider></AppConfigProvider></MemoryRouter>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
