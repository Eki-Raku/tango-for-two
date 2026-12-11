import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright";
import { createServer } from "vite";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const backendPath = "https://fixture.invalid";
const bootstrap = `
import React from "react";
import { createRoot } from "react-dom/client";
import { PersonalModelSettings } from "~/features/settings/PersonalModelSettings";
import { useSettingsApi } from "~/features/settings/useSettingsApi";
import { setStoredAuthTokens } from "~/lib/auth-tokens";
import { loadRuntimeConfig } from "~/lib/runtime-config";
import { useAuthStore } from "~/stores/authStore";
import "~/app.css";
import "~/pages/Settings/Settings.css";
import "~/components/usage/CreditsMeter.css";

const backendPath = ${JSON.stringify(backendPath)};
const identity = { generation: 1, backendScope: backendPath, accountId: "fixture", sessionId: "fixture-session" };
const parent = { purpose: "chat", source: "custom", connection_id: 1, model_name: "fixture-parent", thinking: false };
const data = {
  purposes: ["chat", "diary", "intent"],
  readonly_purposes: ["web_search", "rerank", "embedding"],
  route_parents: { diary: "chat" },
  routes: [parent],
  memory_retrieval_mode: "hybrid",
  connections: [{ id: 1, name: "本机测试连接", base_url: backendPath, enabled: true, has_api_key: true, revision: 1 }],
  platform_package: { name: "本机默认", routes: [
    { purpose: "chat", model_name: "fixture-platform-chat" },
    { purpose: "diary", model_name: "fixture-platform-diary", pricing: { mode: "request", unit_rate: "7" } },
    { purpose: "intent", model_name: "fixture-platform-intent" },
    { purpose: "web_search", model_name: "", web_search_adapter: "search_api" },
    { purpose: "rerank", model_name: "fixture-rerank" },
    { purpose: "embedding", model_name: "fixture-embedding" },
  ] },
  group: { name: "本机模式", credits_per_cycle: "70" },
};
window.isTauri = true;
window.routeChanges = [];
window.recallChanges = [];
window.__TAURI_INTERNALS__ = {
  async invoke(command, request) {
    if (command === "local_game_status") return { identity, readReady: true };
    if (command !== "local_personal_settings" || request.identity.sessionId !== identity.sessionId) {
      throw new Error("Unexpected native invocation: " + command);
    }
    if (request.path === "/my/models" && request.method === "GET") return structuredClone(data);
    if (request.path === "/my/models/memory-retrieval" && request.method === "PUT") {
      window.recallChanges.push(request.body);
      data.memory_retrieval_mode = request.body.mode;
      return { mode: data.memory_retrieval_mode };
    }
    if (request.path === "/my/models/memory-index/7/rebuild" && request.method === "POST") {
      window.recallChanges.push({ rebuild: 7 });
      return { status: "queued" };
    }
    if (request.path === "/my/models/routes" && request.method === "PUT") {
      if (request.body.routes.some(route => !data.purposes.includes(route.purpose))) {
        throw new Error("Unexpected write to a non-editable purpose");
      }
      window.routeChanges.push(request.body.routes);
      data.routes = request.body.routes.filter(route => route.source !== "inherit");
      return structuredClone(data);
    }
    if (request.path === "/my/models/connections/1/catalog" && request.method === "GET") {
      return { connection_revision: 1, state: "never_synced", models: [], last_synced_at: null, last_error_code: null };
    }
    throw new Error("Unexpected native settings path: " + request.path);
  },
};
await loadRuntimeConfig();
setStoredAuthTokens({ accessToken: "fixture-access", refreshToken: "fixture-refresh", sessionId: identity.sessionId }, backendPath);
useAuthStore.setState({ user: { user_id: identity.accountId, user_name: "测试账号" }, status: "authenticated" });
function App() {
  const api = useSettingsApi(backendPath, () => {});
  return React.createElement(PersonalModelSettings, { api, panel: "personal" });
}
createRoot(document.getElementById("root")).render(React.createElement(App));
`;

test("native model settings show child prices, cascade overrides, and keep platform purposes read-only", { timeout: 30_000 }, async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "t2-native-model-settings-"));
  const server = await createServer({
    root, cacheDir, configFile: false, envDir: false, logLevel: "silent",
    resolve: {
      dedupe: ["react", "react-dom"],
      alias: [
        { find: "~/hooks/useAppConfig", replacement: "virtual:model-settings-config" },
        { find: "~", replacement: join(root, "app") },
      ],
    },
    server: { host: "127.0.0.1", port: 0 },
    plugins: [tailwindcss(), {
      name: "native-model-settings-fixture",
      resolveId(id) {
        if (id === "/native-settings.js") return "\0entry";
        if (id === "virtual:model-settings-config") return "\0config";
      },
      load(id) {
        if (id === "\0entry") return bootstrap;
        if (id === "\0config") return `export const useAppConfig = () => ({ backendPath: ${JSON.stringify(backendPath)}, roleId: 7 });`;
      },
      configureServer(vite) {
        vite.middlewares.use("/t2-config.json", (_request, response) => {
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify({ backendPath, buildProfile: "release", transportPolicy: "release-https-required" }));
        });
        vite.middlewares.use("/model-fixture", (_request, response) => {
          response.setHeader("Content-Type", "text/html");
          response.end('<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div><script type="module" src="/native-settings.js"></script>');
        });
      },
    }],
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
      viewport: { width: 390, height: 844 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(9000);
    const errors = [];
    const external = [];
    page.on("pageerror", error => errors.push(error.message));
    const origin = new URL(server.resolvedUrls.local[0]).origin;
    await page.route("**/*", route => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    await page.goto(new URL("/model-fixture", origin).href);
    const parent = page.getByRole("button", { name: "配置聊天", exact: true });
    const expandChat = page.getByRole("button", { name: "展开聊天子用途", exact: true });
    const collapseChat = page.getByRole("button", { name: "收起聊天子用途", exact: true });
    const diary = page.getByRole("button", { name: "配置日记", exact: true });
    const diaryFee = page.getByRole("button", { name: "查看日记模型费用", exact: true });
    await parent.getByText("自定义", { exact: true }).waitFor();
    assert.equal(await diary.count(), 0);
    await expandChat.click();
    await diary.getByText("fixture-parent", { exact: true }).waitFor();
    assert.equal(await diary.getAttribute("data-parent"), "chat");
    await diaryFee.click();
    await page.getByRole("tooltip").filter({ hasText: "不扣平台 Credits" }).filter({ hasText: "来源：本机测试连接" }).waitFor();
    await page.keyboard.press("Escape");

    await diary.click();
    let dialog = page.getByRole("dialog", { name: "配置日记" });
    await dialog.getByRole("radio", { name: "平台模型" }).click();
    await dialog.getByRole("button", { name: "保存用途配置" }).click();
    await diary.getByText("fixture-platform-diary", { exact: true }).waitFor();
    await collapseChat.click();
    await diary.waitFor({ state: "hidden" });
    await parent.getByText("自定义", { exact: true }).waitFor();
    assert.equal(await expandChat.getAttribute("aria-expanded"), "false");
    await expandChat.click();
    await diaryFee.click();
    await page.getByRole("tooltip").filter({ hasText: "每次 7 Credits" }).filter({ hasText: "来源：跟随平台" }).waitFor();
    await page.keyboard.press("Escape");
    await diary.click();
    dialog = page.getByRole("dialog", { name: "配置日记" });
    await dialog.getByRole("button", { name: "查看日记模型 Credit 计算方式" }).click();
    const formula = page.getByRole("dialog", { name: "Credit 计算方式与用量说明" });
    await formula.getByRole("heading", { name: "当前模型 fixture-platform-diary", exact: true }).waitFor();
    await formula.getByText("70 Credits 约可使用 10 次", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await formula.waitFor({ state: "hidden" });
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });

    // Parent save cascades child override back to inherit
    await parent.click();
    dialog = page.getByRole("dialog", { name: "配置聊天" });
    await dialog.getByRole("note").filter({ hasText: /重置已单独指定的 1 项子用途（日记）/ }).waitFor();
    await dialog.getByRole("combobox", { name: "模型名称" }).fill("fixture-parent-v2");
    await dialog.getByRole("button", { name: "保存用途配置" }).click();
    await diary.getByText("fixture-parent-v2", { exact: true }).waitFor();
    await parent.getByText("自定义", { exact: true }).waitFor();

    await diary.click();
    dialog = page.getByRole("dialog", { name: "配置日记" });
    await dialog.getByRole("radio", { name: "自定义" }).click();
    await dialog.getByRole("combobox", { name: "模型连接" }).click();
    await page.getByRole("option", { name: "本机测试连接" }).click();
    await dialog.getByRole("combobox", { name: "模型名称" }).fill("fixture-diary-2");
    await dialog.getByRole("button", { name: "保存用途配置" }).click();
    await diary.getByText("fixture-diary-2", { exact: true }).waitFor();

    await diary.click();
    dialog = page.getByRole("dialog", { name: "配置日记" });
    await dialog.getByRole("radio", { name: "随上级用途" }).click();
    await dialog.getByRole("button", { name: "保存用途配置" }).click();
    await diary.getByText("fixture-parent-v2", { exact: true }).waitFor();

    const intent = page.getByRole("button", { name: "配置意图识别", exact: true });
    await intent.click();
    dialog = page.getByRole("dialog", { name: "配置意图识别", exact: true });
    await dialog.getByRole("radio", { name: "自定义", exact: true }).click();
    await dialog.getByRole("combobox", { name: "模型连接" }).click();
    await page.getByRole("option", { name: "本机测试连接" }).click();
    await dialog.getByRole("combobox", { name: "模型名称" }).fill("fixture-intent");
    await dialog.getByRole("button", { name: "保存用途配置" }).click();
    await intent.getByText("fixture-intent", { exact: true }).waitFor();
    const readonly = page.getByRole("region", { name: "平台内置模型" });
    for (const [label, model] of [["网页搜索", "搜索引擎 API"], ["重排", "fixture-rerank"], ["向量", "fixture-embedding"]]) {
      const row = readonly.locator('[data-readonly="true"]').filter({ has: page.getByText(label, { exact: true }) });
      await row.getByText(model, { exact: true }).waitFor();
      await row.getByText("只读", { exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: `配置${label}`, exact: true }).count(), 0);
    }
    const cards = page.locator(".personal-model-list .model-track-header, .personal-readonly-list .model-track-header");
    const heights = await cards.evaluateAll(items => items.map(item => item.getBoundingClientRect().height));
    assert.equal(heights.length, 5);
    assert.ok(Math.max(...heights) - Math.min(...heights) <= 1, `unequal model cards: ${heights}`);

    const help = page.getByRole("button", { name: "查看记忆检索方式说明", exact: true });
    const tooltip = page.getByRole("tooltip").filter({ hasText: "混合检索" });
    const select = page.getByRole("combobox", { name: "记忆检索", exact: true });
    const save = page.getByRole("button", { name: "保存检索方式", exact: true });
    const rebuild = page.getByRole("button", { name: "重建当前角色索引", exact: true });
    await help.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await tooltip.waitFor();
    await page.keyboard.press("Escape");
    await tooltip.waitFor({ state: "hidden" });
    await help.and(page.locator(":focus")).waitFor();

    for (const label of ["仅全文检索", "仅语义检索", "混合检索（语义 + 全文）"]) {
      await select.click();
      assert.equal(await page.getByRole("option").count(), 3);
      await page.getByRole("option", { name: label, exact: true }).click();
      await save.click();
      await select.getByText(label, { exact: true }).waitFor();
      assert.equal(await save.isDisabled(), true);
      await rebuild.waitFor({ state: label === "仅全文检索" ? "hidden" : "visible" });
    }
    await rebuild.click();
    assert.deepEqual(await page.evaluate(() => window.recallChanges), [
      { mode: "full_text" }, { mode: "semantic" }, { mode: "hybrid" }, { rebuild: 7 },
    ]);

    const mobile = await browser.newPage({ viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true });
    await mobile.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await mobile.goto(new URL("/model-fixture", origin).href);
    const mobileHelp = mobile.getByRole("button", { name: "查看记忆检索方式说明", exact: true });
    const mobileTooltip = mobile.getByRole("tooltip").filter({ hasText: "仅语义检索" });
    await mobileHelp.tap();
    await mobileTooltip.waitFor();
    const bounds = await mobileTooltip.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 360);
    await mobileHelp.tap();
    await mobileTooltip.waitFor({ state: "hidden" });
    await mobile.close();
    const writes = await page.evaluate(() => window.routeChanges);
    assert.equal(writes.length, 5);
    assert.deepEqual(writes.map(routes => routes.find(route => route.purpose === "diary").source), ["platform", "inherit", "custom", "inherit", "inherit"]);
    assert.equal(writes[2].find(route => route.purpose === "diary").model_name, "fixture-diary-2");
    assert.equal(writes[1].find(route => route.purpose === "chat").model_name, "fixture-parent-v2");
    assert.equal(writes[4].find(route => route.purpose === "intent").model_name, "fixture-intent");
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
  } finally {
    await browser?.close();
    await server.close();
    await rm(cacheDir, { recursive: true, force: true });
  }
});
