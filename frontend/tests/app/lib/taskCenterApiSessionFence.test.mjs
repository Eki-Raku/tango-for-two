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
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { language: "zh-CN", languages: ["zh-CN"], platform: "macOS", userAgent: "task center test" },
});

let businessFetches = 0;
globalThis.fetch = async () => {
  businessFetches += 1;
  return new Response(JSON.stringify({ code: 200, data: { tasks: [] } }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};

const { taskCenterApi } = await import("../../../app/lib/api/tasks.ts");
const { downloadAccountExport } = await import("../../../app/lib/api/account-data.ts");
const { downloadBlob } = await import("../../../app/lib/download.ts");
const { setStoredAuthTokens } = await import("../../../app/lib/auth-tokens.ts");

test.after(() => {
  delete globalThis.fetch;
  delete globalThis.document;
  delete globalThis.window;
  delete globalThis.localStorage;
  delete globalThis.navigator;
});

test("task center reads and recovery mutations fail before fetch under a replaced session", async () => {
  const backendPath = "https://api.game.example";
  setStoredAuthTokens({
    accessToken: "access-b",
    refreshToken: "refresh-b",
    sessionId: "session-b",
  }, backendPath);
  businessFetches = 0;
  const scope = { expectedSessionId: "session-a" };

  const outcomes = await Promise.allSettled([
    taskCenterApi.fetchReport(scope, backendPath),
    taskCenterApi.cancelWorkshop("workshop-a", scope, backendPath),
    taskCenterApi.retryAvatar("avatar-a", scope, backendPath),
  ]);

  assert.equal(businessFetches, 0);
  for (const outcome of outcomes) {
    assert.equal(outcome.status, "rejected");
    assert.match(String(outcome.reason), /session/i);
  }
});

test("an export finishing after an account switch does not create a download", async () => {
  const backendPath = "https://api.game.example";
  setStoredAuthTokens({ accessToken: "access-a", refreshToken: "refresh-a", sessionId: "session-a" }, backendPath);
  let finishBlob;
  let blobStarted;
  const started = new Promise((resolve) => { blobStarted = resolve; });
  const pendingBlob = new Promise((resolve) => { finishBlob = resolve; });
  const originalFetch = globalThis.fetch;
  const originalCreateObjectURL = URL.createObjectURL;
  let downloads = 0;
  URL.createObjectURL = () => { downloads += 1; throw new Error("stale download"); };
  let requests = 0;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, `${backendPath}/api/account/data/tasks/27/download`);
    assert.equal(options.headers.Authorization, "Bearer access-a");
    assert.equal(options.redirect, "error");
    requests += 1;
    return {
      ok: true, status: 200,
      headers: new Headers({ "Content-Type": "application/zip" }),
      blob: () => { blobStarted(); return pendingBlob; },
    };
  };
  try {
    await assert.rejects(downloadAccountExport("https://another.example/api/account/data/tasks/27/download", backendPath), /导出文件地址无效/);
    assert.equal(requests, 0);
    const download = downloadAccountExport("/api/account/data/tasks/27/download", backendPath);
    await started;
    setStoredAuthTokens({ accessToken: "access-b", refreshToken: "refresh-b", sessionId: "session-b" }, backendPath);
    finishBlob(new Blob(["synthetic export"]));
    await download;
    assert.equal(requests, 1);
    assert.equal(downloads, 0);
  } finally {
    globalThis.fetch = originalFetch;
    URL.createObjectURL = originalCreateObjectURL;
  }
});

test("a native download abandons encoded bytes when its owner changes before the picker opens", async () => {
  let completeRead;
  let notifyReading;
  let current = true;
  let invokes = 0;
  const reading = new Promise(resolve => { notifyReading = resolve; });
  const originalReader = globalThis.FileReader;
  globalThis.FileReader = class {
    readAsDataURL() {
      completeRead = () => {
        this.result = "data:application/zip;base64,U0FNUExF";
        this.onload();
      };
      notifyReading();
    }
  };
  window.__TAURI_INTERNALS__ = { invoke: () => { invokes += 1; } };
  try {
    const pending = downloadBlob(new Blob(["SAMPLE"]), "account.zip", () => current);
    await Promise.race([reading, pending]);
    assert.equal(typeof completeRead, "function");
    current = false;
    completeRead();
    await pending;
    assert.equal(invokes, 0);
  } finally {
    delete window.__TAURI_INTERNALS__;
    if (originalReader) globalThis.FileReader = originalReader;
    else delete globalThis.FileReader;
  }
});
