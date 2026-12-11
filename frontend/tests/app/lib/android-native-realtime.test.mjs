import assert from "node:assert/strict";
import test from "node:test";
import { webcrypto } from "node:crypto";
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { getStoredAuthTokenSnapshot, setStoredAuthTokens } from "../../../app/lib/auth-tokens.ts";
import {
  adoptAndroidCredentials, androidRequestCredentials, invalidateAndroidSession,
  AndroidSessionUnavailableError, refreshAndroidSession, synchronizeAndroidSession, usesAndroidNativeSession,
} from "../../../app/lib/android-native-session.ts";
import { connectAuthenticatedSse } from "../../../app/lib/authenticated-sse.ts";
import { updateAndroidRealtimePolicy } from "../../../app/lib/android-native-realtime.ts";

const backend = "https://api.game.test";
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** 用受控IPC检查页面凭据与流的竞态，不连接服务器或调用系统通知。 */
test("Android原生会话与页面只共享一条受身份保护的实时路径", async (t) => {
  const storage = new Map();
  globalThis.window = new EventTarget();
  window.crypto = webcrypto;
  globalThis.isTauri = true;
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
    userAgent: "Android", locks: { request: async (_key, _options, callback) => callback() },
  } });
  let native = null;
  let generation = 0;
  let interceptor;
  const calls = [];
  mockIPC(async (command, args) => {
    calls.push({ command, args });
    if (interceptor) {
      const intercepted = interceptor(command, args);
      if (intercepted !== undefined) return intercepted;
    }
    if (command === "android_auth_status") return { generation, scope: native };
    if (command === "android_auth_synchronize") {
      if (!native || native.sessionId !== args.credentials.sessionId) {
        native = { ...args.credentials, generation: ++generation, credentialRevision: 1, accountId: "qa" };
      }
      return { ...native };
    }
    if (command === "android_auth_invalidate") {
      if (native?.generation === args.generation && native.sessionId === args.sessionId) { native = null; generation++; }
    }
    if (command === "android_auth_refresh") return { ...native };
    if (command === "android_realtime_start") return 7;
  });
  const login = (sid) => setStoredAuthTokens({ accessToken: `${sid}-access`, refreshToken: `${sid}-refresh`, sessionId: sid }, backend);
  try {
    await t.test("API屏障采用后台最新轮换且保留同一登录身份", async () => {
      login("one");
      await synchronizeAndroidSession();
      native = { ...native, accessToken: "rotated-access", refreshToken: "rotated-refresh", credentialRevision: 2 };
      const initiating = getStoredAuthTokenSnapshot();
      const [first, second] = await Promise.all([androidRequestCredentials(initiating), androidRequestCredentials(initiating)]);
      assert.equal(first.accessToken, "rotated-access");
      assert.equal(second.refreshToken, "rotated-refresh");
      assert.equal(second.sessionId, "one");
    });
    await t.test("迟到凭据不能覆盖更新的原生轮换或另一个登录", async () => {
      const current = getStoredAuthTokenSnapshot();
      await adoptAndroidCredentials({ ...native, accessToken: "stale", credentialRevision: 1 }, current);
      assert.equal(getStoredAuthTokenSnapshot().accessToken, "rotated-access");
      login("two");
      await adoptAndroidCredentials(native, current);
      assert.equal(getStoredAuthTokenSnapshot().sessionId, "two");
      await synchronizeAndroidSession();
    });
    await t.test("旧登录退出请求迟到时不能撤销已同步的新登录", async () => {
      const old = getStoredAuthTokenSnapshot();
      login("replacement");
      await synchronizeAndroidSession();
      const currentGeneration = generation;
      await invalidateAndroidSession(old);
      assert.equal(native.sessionId, "replacement");
      assert.equal(generation, currentGeneration);
    });
    await t.test("旧刷新令牌交给原生单飞，不另发页面刷新请求", async () => {
      const before = getStoredAuthTokenSnapshot();
      native = { ...native, accessToken: "two-next", refreshToken: "two-next-refresh", credentialRevision: 2 };
      const result = await refreshAndroidSession(backend, before.refreshToken);
      assert.equal(result.accessToken, "two-next");
      const refresh = calls.filter(({ command }) => command === "android_auth_refresh").at(-1);
      assert.equal(refresh.args.refreshToken, before.refreshToken);
      assert.equal(getStoredAuthTokenSnapshot().refreshToken, "two-next-refresh");
    });
    await t.test("SSE只进入原生通道，迟到事件与重复关闭无效", async () => {
      const events = [];
      const connection = connectAuthenticatedSse({ backendPath: backend, onEvent: (event) => events.push(event) });
      await tick();
      const start = calls.findLast(({ command }) => command === "android_realtime_start");
      assert.ok(start);
      start.args.channel.onmessage({ kind: "event", generation, event: { event: "humanized_reply_part", data: "qa" } });
      assert.equal(events.length, 1);
      connection.close(); connection.close();
      start.args.channel.onmessage({ kind: "event", generation, event: { event: "humanized_reply_part", data: "late" } });
      await connection.done;
      assert.equal(events.length, 1);
      assert.equal(calls.filter(({ command }) => command === "android_realtime_stop").length, 1);
    });
    await t.test("临时关闭后可随网络恢复重连，旧订阅不能继续投递", async () => {
      const events = [];
      const connection = connectAuthenticatedSse({ backendPath: backend, onEvent: event => events.push(event.data) });
      try {
        await tick();
        const first = calls.findLast(({ command }) => command === "android_realtime_start");
        first.args.channel.onmessage({ kind: "closed", reason: "unavailable", generation });
        window.dispatchEvent(new Event("online"));
        await tick();
        const next = calls.findLast(({ command }) => command === "android_realtime_start");
        assert.notEqual(next, first);
        first.args.channel.onmessage({ kind: "event", generation, event: { event: "chat_reply", data: "old" } });
        next.args.channel.onmessage({ kind: "event", generation, event: { event: "chat_reply", data: "new" } });
        assert.deepEqual(events, ["new"]);
        next.args.channel.onmessage({ kind: "closed", reason: "forbidden", generation });
        await connection.done;
        window.dispatchEvent(new Event("online"));
        await tick();
        assert.equal(calls.findLast(({ command }) => command === "android_realtime_start"), next);
      } finally { connection.close(); }
    });
    await t.test("本地off直接同步并关闭后台服务，显式退出失效原生身份", async () => {
      const enabled = [];
      window.T2NativeBridge = { setBackgroundMessagingEnabled: (value) => enabled.push(value) };
      await updateAndroidRealtimePolicy({ allowed: true, previewLevel: "off", brand: "Tango for Two", roleNames: {} });
      assert.deepEqual(enabled, [false]);
      assert.equal(calls.findLast(({ command }) => command === "android_realtime_policy").args.policy.previewLevel, "off");
      await invalidateAndroidSession();
      assert.equal(native, null);
    });
    await t.test("同步等待期间换账号，旧IPC结果撤销且新页面凭据保留", async () => {
      login("three");
      let release;
      interceptor = (command, args) => {
        if (command !== "android_auth_synchronize") return undefined;
        const old = { ...args.credentials, generation: ++generation, accountId: "qa", credentialRevision: 1 };
        return new Promise((resolve) => { release = () => resolve(old); });
      };
      const pending = synchronizeAndroidSession();
      await tick();
      login("four");
      release();
      await assert.rejects(pending, /native_session_replaced/);
      assert.equal(getStoredAuthTokenSnapshot().sessionId, "four");
      interceptor = undefined;
    });
    await t.test("原生删除失败留下待清理身份时，显式退出仍调用真正的清理命令", async () => {
      const expected = getStoredAuthTokenSnapshot();
      let deletes = 0;
      interceptor = (command) => {
        if (command === "android_auth_status") return {
          generation, scope: null, pendingClearScope: { backendScope: expected.backendScope, sessionId: expected.sessionId, accountId: "qa" },
        };
        if (command === "android_auth_invalidate") { deletes++; return Promise.resolve(); }
      };
      await invalidateAndroidSession(expected);
      assert.equal(deletes, 1);
      interceptor = undefined;
    });
    await t.test("原生暂时不可用保留凭据，日志只输出固定分类", async () => {
      const current = getStoredAuthTokenSnapshot();
      const warning = console.warn;
      const messages = [];
      console.warn = (message) => messages.push(message);
      interceptor = (command) => {
        if (command === "android_auth_status") return Promise.reject("native_auth_transient");
      };
      try {
        await assert.rejects(synchronizeAndroidSession(), AndroidSessionUnavailableError);
        assert.deepEqual(messages, ["[t2-native-auth] native_auth_transient"]);
        assert.deepEqual(getStoredAuthTokenSnapshot(), current);
      } finally { interceptor = undefined; console.warn = warning; }
    });
    await t.test("网页不启用原生会话", () => {
      setStoredAuthTokens({ accessToken: "http", refreshToken: "http-refresh", sessionId: "debug" }, "http://synthetic.invalid");
      assert.equal(usesAndroidNativeSession(), false);
      globalThis.isTauri = false;
      assert.equal(usesAndroidNativeSession(), false);
    });
  } finally {
    clearMocks();
    delete globalThis.window; delete globalThis.localStorage; delete globalThis.isTauri;
    delete globalThis.navigator;
  }
});
