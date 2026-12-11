import assert from "node:assert/strict";
import test from "node:test";

class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

globalThis.localStorage = new MemoryStorage();
globalThis.window = new EventTarget();
Object.assign(globalThis.window, {
  location: { protocol: "tauri:", hostname: "localhost" },
  __TAURI_INTERNALS__: {},
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
});
globalThis.document = {
  cookie: "",
  documentElement: {
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    dataset: {},
    style: { setProperty() {} },
  },
};
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { language: "zh-CN", languages: ["zh-CN"], platform: "macOS", userAgent: "native runtime config test" },
});

const order = [];
let resolveRuntimeConfig;
const runtimeConfigResponse = new Promise((resolve) => {
  resolveRuntimeConfig = resolve;
});
globalThis.fetch = async (url) => {
  if (String(url).endsWith("/t2-config.json")) {
    order.push("runtime-config:start");
    return runtimeConfigResponse;
  }
  order.push(`unexpected:${String(url)}`);
  throw new Error(`unexpected outbound request: ${String(url)}`);
};

const { getStoredAuthTokens } = await import("../../../app/lib/auth-tokens.ts");
const { useAuthStore } = await import("../../../app/stores/authStore.ts");

test.after(() => {
  delete globalThis.fetch;
  delete globalThis.document;
  delete globalThis.window;
  delete globalThis.localStorage;
  delete globalThis.navigator;
});

test("native hydrate waits for packaged runtime config before restoring a session", async () => {
  useAuthStore.setState({
    user: null,
    accessToken: "",
    refreshToken: "",
    isAuthenticated: false,
    hydrated: false,
    status: "idle",
    error: null,
  });
  const hydration = useAuthStore.getState().hydrate();
  let hydrationSettled = false;
  void hydration.finally(() => {
    hydrationSettled = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(
    order,
    ["runtime-config:start"],
    "credential handling must wait while packaged config is unresolved",
  );
  assert.equal(hydrationSettled, false, "hydrate must await the resolved backend scope");

  resolveRuntimeConfig(new Response(JSON.stringify({
    backendPath: "https://packaged-api.game.example",
  }), { status: 200, headers: { "Content-Type": "application/json" } }));
  await hydration;

  assert.deepEqual(order, ["runtime-config:start"]);
  assert.equal(getStoredAuthTokens("https://packaged-api.game.example").sessionId, "");
  assert.equal(useAuthStore.getState().status, "anonymous");
});
