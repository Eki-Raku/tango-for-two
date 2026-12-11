import assert from "node:assert/strict";
import test from "node:test";

class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

const requests = [];
globalThis.localStorage = new MemoryStorage();
globalThis.window = new EventTarget();
Object.assign(globalThis.window, {
  location: { protocol: "https:", hostname: "app.game.example" },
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
globalThis.fetch = async (url, init = {}) => {
  if (String(url).endsWith("/t2-config.json")) {
    return new Response(JSON.stringify({ backendPath: "https://api.game.example" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  requests.push({ url: String(url), init });
  return new Response(JSON.stringify({ code: 200, data: {} }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};

const { scheduleApi } = await import("../../../../app/lib/api.ts");

test.after(() => {
  delete globalThis.fetch;
  delete globalThis.document;
  delete globalThis.window;
  delete globalThis.localStorage;
});

test("schedule month, ensure, and today requests forward the caller abort signal", async () => {
  requests.length = 0;
  const controller = new AbortController();
  const originalFetch = globalThis.fetch;
  let allStarted;
  const started = new Promise(resolve => { allStarted = resolve; });
  globalThis.fetch = (url, init) => new Promise((_resolve, reject) => {
    requests.push({ url: String(url), init });
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    if (requests.length === 3) allStarted();
  });
  try {
    const results = Promise.allSettled([
      scheduleApi.fetchCalendar(7, "2026-08", "https://api.game.example", controller.signal),
      scheduleApi.ensureCalendar(7, "2026-08", "https://api.game.example", controller.signal),
      scheduleApi.fetchToday(7, "https://api.game.example", controller.signal),
    ]);
    await started;
    controller.abort();
    for (const result of await results) {
      assert.equal(result.status, "rejected");
      assert.equal(result.reason, controller.signal.reason);
    }
    assert.equal(requests.length, 3);
    assert.ok(requests.every(({ init }) => init.signal.reason === controller.signal.reason));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
