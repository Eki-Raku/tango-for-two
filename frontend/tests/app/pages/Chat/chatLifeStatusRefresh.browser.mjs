// 隔离合成回归：真实 React、ChatPageView、hook、store、API fallback 与 Chromium。
// 请求结果和浏览器时钟由 fixture 控制；不等同于 Dot 业务或部署验收。
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const entryId = "\0chat-life-fixture-entry";
const coreId = "\0chat-life-fixture-core";
const sidePanelsId = "\0chat-life-fixture-side-panels";
const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { ChatPageView } from "/app/pages/Chat/ChatView.tsx";
import { ChatActivitySheet } from "/app/pages/Chat/ChatActivitySheet.tsx";
import { ChatRoleNotch } from "/app/components/layout/ChatRoleNotch.tsx";
import { compactRoleStatusLabel } from "/app/components/layout/roleStatusLabel.ts";
import { useChatLifeSnapshot } from "/app/pages/Chat/useChatLifeSnapshot.ts";
import { useChatStore } from "/app/stores/chatStore.ts";
import { useAuthStore } from "/app/stores/authStore.ts";
import { setStoredAuthTokens } from "/app/lib/auth-tokens.ts";
import { loadRuntimeConfig } from "/app/lib/runtime-config.ts";
import { makeAvailablePresence } from "/app/stores/chat/presenceParsing.ts";
const backendPath = "https://synthetic.invalid";
const requests = [];
let roleId = 42, accountId = "synthetic-account", sessionId = "synthetic-session-a";
const ui = createRoot(document.getElementById("root"));
const noOp = () => {};
const baseSnapshot = (id, extra = {}) => ({ role_id: id, role_local_time: "2026-10-20T23:59:00+08:00",
  presence_state: "occupied", current_activity: "合成整理资料", current_activity_until: null,
  current_concern: null, latest_episode_summary: null, next_life_anchor: null,
  relationship_stage: "synthetic", freshness: { status: "fresh", as_of: null, age_seconds: 0 },
  provenance: [], ...extra });
function App() {
  const snapshot = useChatLifeSnapshot({ accountId, backendPath, roleId, remoteReady: true });
  const presence = useChatStore(state => state.rolePresence);
  const matches = useChatStore(state => (state.requestedRoleId ?? state.loadedRoleId) === roleId);
  const label = matches ? presence.label || compactRoleStatusLabel({ connected: true, kind: presence.kind }) : "当前状态待确认";
  const ref = React.useRef(null);
  const edits = React.useRef({});
  const awaiting = useChatStore(state => state.isAwaitingHumanizedReply);
  const scope = { config: { roleId, roleName: "合成角色 " + roleId, companionName: "合成用户", backendPath, remoteReady: true },
    features: {}, user: { user_id: accountId }, displayTimezone: "Asia/Shanghai", ...snapshot,
    messages: [], isSending: false, isBooting: false, isRefreshing: false, hasMore: false, error: null,
    input: "", setConversationDraft: noOp, setComposerInput: noOp,
    composerEditRevisionByConversationRef: edits, conversationEditScopeKey: "", conversationDraftKey: "",
    pendingFailedMessage: null, setPendingFailedMessage: noOp, pendingProactiveFeedback: null,
    setPendingProactiveFeedback: noOp, proactiveFeedbackState: { kind: "idle" }, setProactiveFeedbackState: noOp,
    endRef: ref, scrollRef: ref, isAtBottom: true, newAssistantMessageCount: 0, showChatSkeleton: false,
    handleLoadMore: noOp, handleScroll: noOp, handleRevealNewMessages: noOp, handleSend: noOp,
    handleSendSticker: noOp, handleRetryFailedMessage: noOp, handleDeleteFailedMessage: noOp,
    handleProactiveFeedback: noOp, roleDisplayName: "合成角色 " + roleId, userAvatarUrl: "", roleAvatarUrl: "",
    atmosphereClass: "", vignetteClass: "", stopTypingSignals: {
      handleDraftChange: noOp, handleComposerBlur: noOp } };
  return React.createElement(React.Fragment, null,
    React.createElement(ChatRoleNotch, { name: "合成角色 " + roleId, label, kind: matches ? presence.kind : "unknown", connected: true }),
    React.createElement(ChatActivitySheet, { roleId, roleName: "合成角色 " + roleId, snapshot: snapshot.lifeSnapshot, status: snapshot.lifeSnapshotStatus }),
    React.createElement(ChatPageView, { scope }));
}
function resetRole() {
  useChatStore.setState({ loadedRoleId: roleId, requestedRoleId: roleId,
    rolePresence: makeAvailablePresence(), isAwaitingHumanizedReply: false, typingJobIds: [], messages: [] });
}
function changeSession(next) {
  sessionId = next;
  setStoredAuthTokens({ accessToken: "synthetic-access-" + next, refreshToken: "synthetic-refresh-" + next,
    sessionId: next }, backendPath);
  useAuthStore.setState({ user: { user_id: accountId, user_name: "合成用户" }, accessToken: "synthetic-access-" + next,
    refreshToken: "synthetic-refresh-" + next, hydrated: true, isAuthenticated: true, status: "authenticated" });
  resetRole();
}
const render = () => ui.render(React.createElement(MemoryRouter, null, React.createElement(App)));
window.chatLifeFixture = {
  request(path, options = {}) {
    const kind = path.startsWith("/character/") ? "life" : path.startsWith("/proactive/status") ? "status" : path.startsWith("/schedule/today") ? "fallback" : "other";
    if (kind === "other") return Promise.resolve([]);
    return new Promise((resolve, reject) => requests.push({ path, kind, options, resolve, reject }));
  },
  calls: () => requests.map((item, index) => ({ index, path: item.path, kind: item.kind,
    session: item.options.expectedSessionId, aborted: item.options.signal?.aborted || false })),
  resolve: (index, value) => requests[index].resolve(value),
  snapshot: (index, extra = {}) => {
    const id = Number(requests[index].path.match(/character\/(\d+)/)[1]);
    requests[index].resolve(baseSnapshot(id, extra));
  },
  fail: index => requests[index].reject(new Error("合成读取失败")),
  role: next => { roleId = next; resetRole(); render(); },
  session: next => { changeSession(next); render(); },
  queue: until => useChatStore.setState({ isAwaitingHumanizedReply: true,
    rolePresence: { kind: "delayed", label: "消息已收到，稍后回复", source: "queued_ack",
      until, detail: "预计 00:04 后看到", updatedAt: Date.now() } }),
  world: () => window.dispatchEvent(new CustomEvent("t2-world-state-changed", { detail: { roleId } })),
  state: () => ({ roleId, sessionId, presence: useChatStore.getState().rolePresence }),
  unmount: () => ui.unmount(),
};
await loadRuntimeConfig();
changeSession(sessionId);
render();
`;

const calls = page => page.evaluate(() => window.chatLifeFixture.calls());
const expectCount = (page, kind, count) => page.waitForFunction(({ kind, count }) =>
  window.chatLifeFixture?.calls().filter(item => item.kind === kind).length === count, { kind, count }, { timeout: 2500 });
const latest = async (page, kind) => (await calls(page)).filter(item => item.kind === kind).at(-1).index;
const header = page => page.locator(".chat-role-notch");
const life = page => page.locator(".chat-life-summary, .life-overview");
const resolveStatus = async (page, index, status = "blocked", extra = {}) => page.evaluate(({ index, status, extra }) =>
  window.chatLifeFixture.resolve(index, { role_id: window.chatLifeFixture.state().roleId,
    current: { interruptibility: status, activity: status === "free" ? "合成散步" : "合成整理资料" }, ...extra }), { index, status, extra });
const resolveSnapshot = async (page, index, extra = {}) => page.evaluate(({ index, extra }) => window.chatLifeFixture.snapshot(index, extra), { index, extra });
const fail = (page, index) => page.evaluate(index => window.chatLifeFixture.fail(index), index);
async function loadBusy(page, extra = {}) {
  await resolveStatus(page, await latest(page, "status"));
  await expectCount(page, "life", 1);
  await resolveSnapshot(page, await latest(page, "life"), extra);
  await life(page).getByText("忙碌", { exact: true }).waitFor();
  assert.match(await header(page).innerText(), /正在合成整理资料/);
}
async function failPresence(page) {
  const count = (await calls(page)).filter(item => item.kind === "fallback").length;
  await fail(page, await latest(page, "status"));
  await expectCount(page, "fallback", count + 1);
  await fail(page, await latest(page, "fallback"));
}

const scenarios = [
  ["首读等待及没有当前日程时不推断角色有空", async page => {
    assert.match(await life(page).innerText(), /正在更新近况/);
    assert.doesNotMatch(await header(page).innerText(), /有空/);
    await page.evaluate(index => window.chatLifeFixture.resolve(index,
      { role_id: 42, current: null, active_block: null, schedule_posture: "unknown" }), await latest(page, "status"));
    await expectCount(page, "life", 1);
    await resolveSnapshot(page, await latest(page, "life"), { presence_state: "away", current_activity: null });
    await header(page).getByText("当前状态待确认", { exact: true }).waitFor();
    await life(page).getByText("未知", { exact: true }).waitFor();
    assert.doesNotMatch(await life(page).innerText(), /忙碌|空闲/);
  }],
  ["首次状态和近况读取失败仍允许发消息", async page => {
    await failPresence(page);
    await expectCount(page, "life", 1);
    await fail(page, await latest(page, "life"));
    await life(page).getByText("暂时无法获取近况。", { exact: true }).waitFor();
    assert.match(await header(page).innerText(), /当前状态待确认/);
    assert.equal(await page.getByPlaceholder("你想说什么...").isEnabled(), true);
    assert.doesNotMatch(await life(page).innerText(), /合成整理资料|有空/);
  }],
  ["focus 与 world 合并在途读取，旧 free 不覆盖新 busy", async page => {
    const stale = await latest(page, "status");
    await page.evaluate(() => { window.dispatchEvent(new Event("focus")); window.chatLifeFixture.world(); });
    assert.equal((await calls(page)).filter(item => item.kind === "status").length, 1);
    await resolveStatus(page, stale, "free");
    await expectCount(page, "status", 2);
    assert.doesNotMatch(await header(page).innerText(), /有空/);
    assert.equal((await calls(page)).filter(item => item.kind === "life").length, 0);
    await resolveStatus(page, await latest(page, "status"));
    await expectCount(page, "life", 1);
    await resolveSnapshot(page, await latest(page, "life"));
    await life(page).getByText("忙碌", { exact: true }).waitFor();
    assert.match(await header(page).innerText(), /正在合成整理资料/);
    assert.equal((await calls(page)).filter(item => item.kind === "status").length, 2);
  }],
  ["world 更新使正在读取的旧近况失效，新近况完成后才确认当前状态", async page => {
    await resolveStatus(page, await latest(page, "status"));
    await expectCount(page, "life", 1);
    const stale = await latest(page, "life");
    await page.evaluate(() => window.chatLifeFixture.world());
    await expectCount(page, "status", 2);
    assert.equal((await calls(page)).find(item => item.index === stale).aborted, true);
    await resolveSnapshot(page, stale, { presence_state: "available", current_activity: "旧近况合成散步" });
    await page.clock.runFor(1);
    assert.doesNotMatch(await life(page).innerText(), /旧近况/);
    await resolveStatus(page, await latest(page, "status"));
    await expectCount(page, "life", 2);
    await resolveSnapshot(page, await latest(page, "life"), { current_activity: "新近况合成整理资料" });
    await life(page).getByText("忙碌", { exact: true }).waitFor();
    assert.match(await life(page).innerText(), /新近况合成整理资料/);
  }],
  ["busy 到活动结束只补读一次，并保留当前 idle 事实", async page => {
    await loadBusy(page, { current_activity_until: "2026-10-20T15:59:30Z" });
    await page.clock.runFor(29999);
    assert.equal((await calls(page)).filter(item => item.kind === "status").length, 1);
    await page.clock.runFor(1);
    await expectCount(page, "status", 2);
    await resolveStatus(page, await latest(page, "status"), "free");
    await expectCount(page, "life", 2);
    await resolveSnapshot(page, await latest(page, "life"), { presence_state: "available", current_activity: "合成休息", current_activity_until: null });
    await life(page).getByText("在线", { exact: true }).waitFor();
    assert.match(await header(page).innerText(), /现在有空/);
    await page.clock.runFor(10000);
    assert.equal((await calls(page)).filter(item => item.kind === "status").length, 2);
  }],
  ["断网后页头待确认，生活卡保留历史并在返回前台恢复", async page => {
    await loadBusy(page);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expectCount(page, "status", 2);
    await failPresence(page);
    await expectCount(page, "life", 2);
    await fail(page, await latest(page, "life"));
    await life(page).getByText("当前状态待确认 · 显示上次近况", { exact: true }).waitFor();
    assert.match(await header(page).innerText(), /当前状态待确认/);
    assert.match(await life(page).innerText(), /上次读取的安排[\s\S]*未知[\s\S]*合成整理资料/);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expectCount(page, "status", 3);
    await resolveStatus(page, await latest(page, "status"), "free");
    await expectCount(page, "life", 3);
    await resolveSnapshot(page, await latest(page, "life"), { presence_state: "available", current_activity: "合成休息" });
    await life(page).getByText("在线", { exact: true }).waitFor();
  }],
  ["A → B → A 迟到读取不进入新请求边界，卸载后不再刷新", async page => {
    const oldA = await latest(page, "status");
    await page.evaluate(() => window.chatLifeFixture.role(7));
    await expectCount(page, "status", 2);
    const oldB = await latest(page, "status");
    await page.evaluate(() => window.chatLifeFixture.role(42));
    await expectCount(page, "status", 3);
    assert.equal((await calls(page)).find(item => item.index === oldA).aborted, true);
    assert.equal((await calls(page)).find(item => item.index === oldB).aborted, true);
    await resolveStatus(page, await latest(page, "status"));
    await expectCount(page, "life", 1);
    await resolveSnapshot(page, await latest(page, "life"));
    await life(page).getByText("忙碌", { exact: true }).waitFor();
    await page.evaluate(({ oldA, oldB }) => {
      window.chatLifeFixture.resolve(oldA, { role_id: 42, current: { interruptibility: "free" } });
      window.chatLifeFixture.resolve(oldB, { role_id: 7, current: { interruptibility: "free" } });
    }, { oldA, oldB });
    await page.clock.runFor(1);
    assert.match(await header(page).innerText(), /正在合成整理资料/);
    assert.equal((await calls(page)).filter(item => item.kind === "life").length, 1);
    await page.evaluate(() => window.chatLifeFixture.unmount());
    const count = (await calls(page)).length;
    await page.evaluate(() => { window.dispatchEvent(new Event("focus")); window.chatLifeFixture.world(); });
    await page.clock.runFor(120000);
    assert.equal((await calls(page)).length, count);
  }],
  ["会话切换后旧近况响应不串入新会话", async page => {
    await resolveStatus(page, await latest(page, "status"));
    await expectCount(page, "life", 1);
    const oldLife = await latest(page, "life");
    await page.evaluate(() => window.chatLifeFixture.session("synthetic-session-b"));
    await expectCount(page, "status", 2);
    assert.equal((await calls(page)).find(item => item.index === oldLife).aborted, true);
    assert.doesNotMatch(await life(page).innerText(), /合成整理资料/);
    const currentStatus = await latest(page, "status");
    assert.equal((await calls(page)).find(item => item.index === currentStatus).session, "synthetic-session-b");
    await resolveStatus(page, currentStatus);
    await expectCount(page, "life", 2);
    await resolveSnapshot(page, await latest(page, "life"), { current_activity: "新会话合成活动" });
    await life(page).getByText("新会话合成活动", { exact: true }).waitFor();
    await resolveSnapshot(page, oldLife, { current_activity: "旧会话合成活动", presence_state: "available" });
    await page.clock.runFor(1);
    assert.doesNotMatch(await life(page).innerText(), /旧会话/);
  }],
  ["重新确认状态不丢掉已接收消息的等待期限", async page => {
    const until = Date.parse("2026-10-20T16:04:00Z") / 1000;
    await page.evaluate(until => window.chatLifeFixture.queue(until), until);
    await failPresence(page);
    await expectCount(page, "life", 1);
    await fail(page, await latest(page, "life"));
    assert.equal(await page.evaluate(() => window.chatLifeFixture.state().presence.until), until);
    assert.equal(await page.locator(".chat-composer-notice").count(), 0);
    assert.doesNotMatch(await page.locator(".chat-composer-dock").innerText(), /继续补充|停止等待/);
    await page.getByRole("dialog").press("Escape");
    assert.equal(await page.getByRole("button", { name: "停止回复" }).count(), 0);
  }],
  ["请求返回另一角色 payload 时降为待确认，保留本角色近况", async page => {
    await resolveStatus(page, await latest(page, "status"), "free", { role_id: 7 });
    await expectCount(page, "life", 1);
    await resolveSnapshot(page, await latest(page, "life"));
    await life(page).getByText("忙碌", { exact: true }).waitFor();
    assert.match(await header(page).innerText(), /当前状态待确认/);
    assert.doesNotMatch(await header(page).innerText(), /有空/);
  }],
];

test("聊天状态读取跨首建、刷新、活动边界和会话时保持真实语义", { timeout: 60000 }, async context => {
  const server = await createServer({ configFile: false, envDir: false, root, logLevel: "silent",
    cacheDir: "node_modules/.vite/chat-life-refresh", optimizeDeps: { noDiscovery: true, include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime", "react-router", "zustand", "zustand/middleware", "framer-motion", "lucide-react", "radix-ui", "@radix-ui/react-slot", "class-variance-authority", "clsx", "tailwind-merge", "react-day-picker", "react-day-picker/locale", "use-sync-external-store/shim"] }, resolve: { dedupe: ["react", "react-dom"], alias: [
      { find: "~/components/chat/RelationshipStatusSheet", replacement: "virtual:chat-life-side-panels" },
      { find: "~/components/chat/RelationshipContinuitySheet", replacement: "virtual:chat-life-side-panels" },
      { find: "~", replacement: `${root}/app` },
    ] }, server: { host: "127.0.0.1", port: 0 },
    plugins: [{ name: "chat-life-fixture", enforce: "pre", resolveId(id, importer) {
      if (id.endsWith("/access/AccessProvider") || id === "./AccessProvider") return "\0chat-life-access";
      if (id === "/chat-life-fixture-entry.js") return entryId;
      if (id === "virtual:chat-life-side-panels") return sidePanelsId;
      if (id === "./core" && importer?.includes("/app/lib/api/")) return coreId;
    }, load(id) {
      if (id === "\0chat-life-access") return "export const useAccess = () => ({ can: () => true, canVisit: () => true });";
      if (id === entryId) return fixture;
      if (id === sidePanelsId) return "export const RelationshipStatusSheet = () => null; export const RelationshipContinuitySheet = () => null;";
      if (id === coreId) return "export const request = (...args) => window.chatLifeFixture.request(...args); export const requestForm = request;";
    }, configureServer(vite) {
      vite.middlewares.use("/t2-config.json", (_request, response) => {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ backendPath: "https://synthetic.invalid" }));
      });
      vite.middlewares.use("/chat-life-fixture", (_request, response) => {
        response.setHeader("Content-Type", "text/html");
        response.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>聊天状态隔离合成回归</title><style>body{font:16px sans-serif}.chat-role-notch{padding:12px}.chat-role-notch-status-label{margin-left:12px}.chat-life-summary{border:1px solid;padding:12px}svg{width:16px;height:16px}</style><div id="root"></div><script type="module" src="/chat-life-fixture-entry.js"></script></html>');
      });
    } }],
  });
  let browser;
  try {
    await server.listen();
    const origin = server.resolvedUrls.local[0];
    browser = await chromium.launch({ headless: true });
    for (const [name, scenario] of scenarios) await context.test(name, async () => {
      const page = await browser.newPage({ timezoneId: "America/New_York" });
      const failures = [];
      page.on("pageerror", error => failures.push(error.stack || error.message));
      page.on("console", message => { if (message.type() === "error") failures.push(message.text()); });
      await page.route("**/*", route => new URL(route.request().url()).origin === new URL(origin).origin ? route.continue() : route.abort());
      try {
        const time = new Date("2026-10-20T15:59:00Z");
        await page.clock.install({ time }); await page.clock.pauseAt(time);
        await page.goto(`${origin}chat-life-fixture`);
        await expectCount(page, "status", 1);
        assert.equal(await page.locator("vite-error-overlay").count(), 0);
        const identity = page.getByRole("button", { name: /合成角色 42，.*查看近况与日程/ });
        assert.equal(await identity.count(), 1);
        assert.equal(await identity.locator(".chat-role-notch-name").innerText(), "合成角色 42");
        assert.equal(await identity.locator("button").count(), 0);
        await identity.click();
        assert.equal(await page.locator(".chat-role-full-name").innerText(), "合成角色 42");
        await scenario(page);
        assert.deepEqual(failures, []);
      } catch (error) { context.diagnostic(JSON.stringify({ failures, fixture: await page.evaluate(() => window.chatLifeFixture?.calls()), body: (await page.locator("body").innerText()).slice(0, 1500) })); throw error; } finally { await page.close(); }
    });
  } finally { await browser?.close(); await server.close(); }
});
