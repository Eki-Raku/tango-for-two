import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const fixture = `
import { create } from "zustand";
export const DEFAULT_RUNTIME_CONFIG = {
  backendPath: "", mode: "web", roleId: 0, roleName: "未选择角色", companionName: "", theme: "system",
  avatarUrl: "", chatBackgroundUrl: "", configurationError: "",
};
let runtime = { ...DEFAULT_RUNTIME_CONFIG, backendPath: "https://qa.invalid", mode: "desktop" };
export const getRuntimeConfig = () => runtime;
export const loadRuntimeConfig = async () => {};
export const persistRuntimeConfig = () => { throw new Error("native role must not be persisted in generic config"); };
export const localGameReadsEnabled = () => true;
export const LOCAL_CHAT_ROLE_EVENT = "t2:local-chat-role";
export const AUTH_SESSION_CHANGED_EVENT = "fixture-session-changed";
export const readLocalChatRole = () => 7;
export const waitForNativeGameSession = async () => {};
export const useAuthStore = create(() => ({ user: { user_id: "fixture", user_name: "玩家" }, sessionId: "fixture-session" }));
export const getStoredAuthTokens = () => ({ sessionId: useAuthStore.getState().sessionId });
export const useRoleStore = create(() => ({ roles: [], verifiedRosterScope: "" }));
export const clearPrivateAssetScope = () => {};
export const resolveScopedAssetUrl = async () => "";
export const systemApi = {};
let fetchRoles = async () => [{ role_id: 7, role_name: "本机角色" }];
export const roleApi = { fetchList: () => fetchRoles() };
export function setTheme() {
  runtime = { ...runtime, theme: "dark" };
  window.dispatchEvent(new Event("app-config-changed"));
}
export function newSession() {
  fetchRoles = () => new Promise(() => {});
  useAuthStore.setState({ sessionId: "fixture-next-session" });
  window.dispatchEvent(new Event(AUTH_SESSION_CHANGED_EVENT));
}
`;
const entry = `
import React from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { AppConfigProvider, useAppConfig } from "/app/hooks/useAppConfig.ts";
import { setTheme, newSession } from "virtual:native-config";
window.controls = { setTheme, newSession };
function Display() {
  const { roleId, roleName, theme } = useAppConfig();
  return React.createElement("output", null, JSON.stringify({ roleId, roleName, theme }));
}
createRoot(document.getElementById("root")).render(React.createElement(MemoryRouter, null,
  React.createElement(AppConfigProvider, { sessionKey: "fixture" }, React.createElement(Display))));
`;

test("native role survives runtime config sync and clears at a session boundary", { timeout: 30000 }, async context => {
  const cacheDir = await mkdtemp(join(tmpdir(), "t2-native-config-"));
  context.after(() => rm(cacheDir, { recursive: true, force: true }));
  const server = await createServer({
    configFile: false, envDir: false, root, cacheDir, logLevel: "silent",
    optimizeDeps: { noDiscovery: true, include: ["react", "react-dom", "react-dom/client", "react-router", "zustand"] },
    resolve: { dedupe: ["react", "react-dom", "zustand"], alias: [
      ...[
        "~/lib/api/system", "~/lib/api/role", "~/lib/api/transport", "~/lib/api/local-chat",
        "~/lib/native-game-auth", "~/lib/auth-tokens", "~/lib/private-assets", "~/lib/runtime-config",
        "~/stores/authStore", "~/stores/roleStore",
      ].map(find => ({ find, replacement: "virtual:native-config" })),
      { find: "~", replacement: `${root}/app` },
    ] },
    server: { host: "127.0.0.1", port: 0 },
    plugins: [{
      name: "native-config-fixture",
      resolveId(id) {
        if (id === "/fixture-entry.js") return "\0entry";
        if (id === "virtual:native-config") return "\0fixture";
      },
      load(id) {
        if (id === "\0entry") return entry;
        if (id === "\0fixture") return fixture;
      },
      configureServer(vite) {
        vite.middlewares.use("/fixture", (_req, res) => {
          res.setHeader("Content-Type", "text/html");
          res.end('<div id="root"></div><script type="module" src="/fixture-entry.js"></script>');
        });
      },
    }],
  });
  let browser;
  const errors = [];
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage();
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(new URL("/fixture", server.resolvedUrls.local[0]).href);
    const display = page.locator("output");
    const expectDisplay = state => page.waitForFunction(expected => {
      const display = document.querySelector("output");
      if (!display) return false;
      const actual = JSON.parse(display.textContent);
      return Object.entries(expected).every(([key, value]) => actual[key] === value);
    }, state, { timeout: 5000 });
    await expectDisplay({ roleId: 7 });
    await page.evaluate(() => window.controls.setTheme());
    await expectDisplay({ theme: "dark" });
    assert.deepEqual(JSON.parse(await display.textContent()), { roleId: 7, roleName: "本机角色", theme: "dark" });
    await page.evaluate(() => window.controls.newSession());
    await expectDisplay({ roleId: 0, roleName: "未选择角色", theme: "dark" });
    assert.deepEqual(errors, []);
  } catch (error) {
    if (errors.length) throw new Error(`Native config fixture page errors: ${errors.join("\n")}`, { cause: error });
    throw error;
  } finally {
    await browser?.close();
    await server.close();
  }
});
