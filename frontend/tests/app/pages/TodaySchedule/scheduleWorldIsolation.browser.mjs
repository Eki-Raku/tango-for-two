// 真实日程组件、Zustand 与 Chromium；API 为隔离合成数据，不生成真实日程。
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const entry = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import Page from "/app/pages/TodaySchedule/TodaySchedule.tsx";
import { scheduleApi } from "/app/lib/api/schedule.ts";
import { useChatStore } from "/app/stores/chatStore.ts";
import { useAuthStore } from "/app/stores/authStore.ts";
import { setStoredAuthTokens } from "/app/lib/auth-tokens.ts";
import { loadRuntimeConfig } from "/app/lib/runtime-config.ts";
import { fixtureSchedule } from "/e2e/current-day-schedule.data.ts";
const reads = [], ensures = [];
scheduleApi.fetchCalendar = async (roleId, month) => ({ role_id: roleId, month,
  today: "2026-10-10", timezone_name: "Asia/Shanghai", status: "missing",
  generation_version: 1, current_phase: null, days: [] });
scheduleApi.ensureCalendar = (roleId, month, backend, signal) =>
  new Promise((resolve, reject) => ensures.push({ signal, resolve, reject }));
scheduleApi.fetchToday = (roleId, backend, signal) =>
  new Promise(resolve => reads.push({ signal, resolve, roleId }));
await loadRuntimeConfig();
setStoredAuthTokens({ accessToken: "synthetic", refreshToken: "synthetic", sessionId: "synthetic" }, "http://isolated.invalid");
useAuthStore.setState({ user: { user_id: "synthetic" }, accessToken: "synthetic", refreshToken: "synthetic" });
const world = chapterId => useChatStore.getState().resetConversationScope(999, chapterId, "world-" + chapterId);
world(1);
window.scheduleWorld = { world,
  reads: () => reads.map(r => ({ aborted: r.signal.aborted })),
  ensures: () => ensures.length,
  resolve: (index, label) => { const data = fixtureSchedule(3); data.blocks[3].activity = label;
    data.current = data.blocks[3]; reads[index].resolve(data); },
  rejectEnsure: index => ensures[index].reject(new Error("旧世界请求已取消")),
};
const roleClock = {lifeSnapshot:{role_id:999,role_local_time:"2026-10-10T09:30:00+08:00"}};
createRoot(document.getElementById("root")).render(React.createElement(MemoryRouter, null,
  React.createElement(Routes, null,
    React.createElement(Route, {element:React.createElement(Outlet, {context:roleClock})},
      React.createElement(Route, {path:"*",element:React.createElement(Page)})))));
`;

test("切换世界立即移除旧日程，并允许同月重新ensure及隔离迟到回执", { timeout: 45000 }, async () => {
  const server = await createServer({ configFile: false, envDir: false, root, logLevel: "error",
    cacheDir: "node_modules/.vite/schedule-world", optimizeDeps: { noDiscovery: true, include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime", "react-router", "zustand", "zustand/middleware", "lucide-react", "radix-ui", "@radix-ui/react-slot", "framer-motion", "class-variance-authority", "clsx", "tailwind-merge"] },
    resolve: { dedupe: ["react", "react-dom"], alias: [
      { find: /^.*\/AccessProvider(?:\.tsx)?$/, replacement: "virtual:schedule-access" },
      { find: "~/hooks/useAppConfig", replacement: `${root}/e2e/current-day-schedule.mounted-config.ts` },
      { find: "~", replacement: `${root}/app` },
    ] }, server: { host: "127.0.0.1", port: 0 },
    plugins: [{ name: "schedule-world-fixture", resolveId(id) {
      if (id === "/schedule-world-entry.js") return "\0schedule-world";
      if (id === "virtual:schedule-access") return "\0schedule-access";
    }, load(id) {
      if (id === "\0schedule-world") return entry;
      if (id === "\0schedule-access") return "export const useAccess = () => ({ can: () => true, canVisit: () => true });";
    }, configureServer(vite) {
      vite.middlewares.use("/schedule-world", (_req, res) => {
        res.setHeader("Content-Type", "text/html");
        res.end('<div id="root"></div><script type="module" src="/schedule-world-entry.js"></script>');
      });
    } }],
  });
  let browser;
  const errors = [], unexpected = [];
  try {
    await server.listen();
    const origin = server.resolvedUrls.local[0];
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    page.on("pageerror", error => errors.push(error.message));
    await page.clock.install({ time: new Date("2026-10-10T01:30:00Z") });
    await page.clock.pauseAt(new Date("2026-10-10T01:30:00Z"));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/t2-config.json") return route.fulfill({ json: { backendPath: "http://isolated.invalid" } });
      if (url.origin === new URL(origin).origin && !url.pathname.startsWith("/api")) return route.continue();
      unexpected.push(url.href); return route.abort();
    });
    await page.goto(`${origin}schedule-world`);
    await page.waitForFunction(() => window.scheduleWorld?.ensures() === 1);
    await page.evaluate(() => window.scheduleWorld.resolve(0, "旧世界安排"));
    await page.getByText("旧世界安排", { exact: true }).first().waitFor();
    await page.evaluate(() => window.scheduleWorld.world(2));
    await page.waitForFunction(() => window.scheduleWorld.ensures() === 2);
    assert.equal(await page.getByText("旧世界安排", { exact: true }).count(), 0);
    await page.evaluate(() => window.scheduleWorld.world(3));
    await page.waitForFunction(() => window.scheduleWorld.ensures() === 3);
    assert.equal(await page.evaluate(() => window.scheduleWorld.reads()[1].aborted), true);
    await page.evaluate(() => { window.scheduleWorld.resolve(1, "迟到旧安排"); window.scheduleWorld.rejectEnsure(1); });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.clock.runFor(20);
    assert.equal(await page.evaluate(() => window.scheduleWorld.ensures()), 3, "旧ensure失败不能清掉新世界标记");
    const latest = await page.evaluate(() => window.scheduleWorld.reads().length - 1);
    await page.evaluate(index => window.scheduleWorld.resolve(index, "新世界安排"), latest);
    await page.getByText("新世界安排", { exact: true }).first().waitFor();
    assert.equal(await page.getByText("迟到旧安排", { exact: true }).count(), 0);
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
  } catch (error) {
    throw new Error(`${String(error)}; pageerrors=${JSON.stringify(errors)}; unexpected=${JSON.stringify(unexpected)}`, { cause: error });
  } finally { await browser?.close(); await server.close(); }
});
