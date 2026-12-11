import assert from "node:assert/strict";
import test from "node:test";

// 真实 store 发码链；仅配置读取和 API 响应在内存内控制。
class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}
globalThis.localStorage = new MemoryStorage();
globalThis.window = new EventTarget();
Object.assign(window, {
  location: { protocol: "tauri:", hostname: "localhost" },
  __TAURI_INTERNALS__: {},
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
});
globalThis.document = {
  cookie: "",
  documentElement: {
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    dataset: {}, style: { setProperty() {} },
  },
};
globalThis.CustomEvent = class extends Event {
  constructor(type, init = {}) { super(type, init); this.detail = init.detail; }
};
Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
  language: "zh-CN", languages: ["zh-CN"], platform: "test", userAgent: "synthetic auth isolation",
} });
let externalRequests = 0;
globalThis.fetch = async url => {
  if (String(url).endsWith("/t2-config.json")) {
    return new Response(JSON.stringify({ backendPath: "https://synthetic.invalid" }), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
  }
  externalRequests++;
  throw new Error("Unexpected external I/O");
};
const { authApi } = await import("../../../app/lib/api.ts");
const { useAuthStore } = await import("../../../app/stores/authStore.ts");
const { setStoredAuthTokens } = await import("../../../app/lib/auth-tokens.ts");
const originalSend = authApi.sendCode;
const originalLogin = authApi.login;
const originalRegister = authApi.register;
test.after(() => {
  authApi.sendCode = originalSend;
  authApi.login = originalLogin;
  authApi.register = originalRegister;
  assert.equal(externalRequests, 0);
  for (const name of ["fetch", "CustomEvent", "document", "window", "localStorage", "navigator"]) delete globalThis[name];
});

for (const action of ["login", "register"]) {
  for (const replaced of [false, true]) {
    test(`${action} failure ${replaced ? "preserves a newer session" : "still reports the current attempt"}`, async () => {
      let reject, entered;
      const started = new Promise(resolve => { entered = resolve; });
      authApi[action] = async () => { entered(); return new Promise((_, no) => { reject = no; }); };
      setStoredAuthTokens({ accessToken: "", refreshToken: "", sessionId: "" }, "https://synthetic.invalid");
      useAuthStore.setState({ user: null, accessToken: "", refreshToken: "", isAuthenticated: false,
        hydrated: true, status: "anonymous", error: null });
      const request = useAuthStore.getState()[action]({ target: "old@synthetic.invalid", channel: "email", code: "123456" });
      const failure = new Error("合成旧请求失败");
      const settled = assert.rejects(request, error => error === failure);
      await started;
      if (replaced) {
        const tokens = setStoredAuthTokens({ accessToken: "new-access", refreshToken: "new-refresh", sessionId: "new-session" }, "https://synthetic.invalid");
        useAuthStore.setState({ user: { user_id: "new-account" }, accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken, isAuthenticated: true, hydrated: true, status: "authenticated", error: null });
      }
      const before = useAuthStore.getState();
      reject(failure);
      await settled;
      if (replaced) assert.equal(useAuthStore.getState(), before);
      else {
        assert.equal(useAuthStore.getState().status, "anonymous");
        assert.equal(useAuthStore.getState().error.message, failure.message);
      }
    });
  }
}

for (const status of ["anonymous", "authenticated", "loading", "hydrating", "unavailable"]) {
  for (const failure of [false, true]) {
    test(`sendCode ${failure ? "failure" : "success"} preserves ${status} state and its current error`, async () => {
      let resolve, reject;
      const response = new Promise((yes, no) => { resolve = yes; reject = no; });
      const args = [];
      authApi.sendCode = async (...values) => { args.push(values); return response; };
      const currentError = { message: "当前认证操作的错误", timestamp: 17 };
      useAuthStore.setState({ status, error: currentError, isAuthenticated: status === "authenticated" });
      const initial = useAuthStore.getState();
      const pending = initial.sendCode("a@synthetic.invalid", "email", "login");
      // 发码开始、成功及失败都不能占用或结束其他认证操作。
      assert.equal(useAuthStore.getState(), initial);
      await new Promise(done => setTimeout(done, 0));
      assert.deepEqual(args, [["a@synthetic.invalid", "email", "login", "https://synthetic.invalid"]]);
      if (failure) {
        const error = new Error("合成发码错误");
        reject(error);
        await assert.rejects(pending, actual => actual === error);
      } else {
        const result = { target: "a@synthetic.invalid", channel: "email", purpose: "login", expires_in: 600, cooldown_seconds: 60 };
        resolve(result);
        assert.equal(await pending, result);
      }
      assert.equal(useAuthStore.getState(), initial);
    });
  }
}
