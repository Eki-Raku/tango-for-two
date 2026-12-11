// auth-session 契约测试共享支撑：被测模块导入、浏览器全局安装与 token 存取包装。
// 用法：auth-session.test.mjs 引入本文件与 auth-session-parts/cases-0N.mjs；
// 每个分片文件自行注册 test.beforeEach/afterEach（node:test 根 hook 属于各文件上下文）。
import {
  AUTH_SESSION_EXPIRED_EVENT,
  AuthRefreshTerminalError,
  clearAuthSessionIfRequestTokensCurrent,
  getTrustedSessionRecoveryGeneration,
  notifyTrustedSessionRecovered,
  refreshAccessTokenSingleFlight,
  waitForTrustedSessionReplacement,
} from "../../../app/lib/auth-session.ts";
import {
  clearStoredAuthTokens,
  getStoredAuthTokenSnapshot,
  getStoredAuthTokens as getScopedStoredAuthTokens,
  setStoredAuthTokens as setScopedStoredAuthTokens,
} from "../../../app/lib/auth-tokens.ts";

const TEST_BACKEND = "https://api.game.test";
const getStoredAuthTokens = (backendPath = TEST_BACKEND) =>
  getScopedStoredAuthTokens(backendPath);
const setStoredAuthTokens = (tokens, backendPath = TEST_BACKEND, hooks = undefined) =>
  setScopedStoredAuthTokens(tokens, backendPath, hooks);

class MemoryStorage {
  #values = new Map();

  onGet = null;

  getItem(key) {
    const value = this.#values.get(key) ?? null;
    this.onGet?.(key);
    return value;
  }

  setItem(key, value) {
    this.#values.set(key, String(value));
  }

  removeItem(key) {
    this.#values.delete(key);
  }
}

class SerialWebLocks {
  #tails = new Map();

  request(name, _options, callback) {
    const previous = this.#tails.get(name) || Promise.resolve();
    const current = previous.catch(() => undefined).then(callback);
    const tail = current.then(
      () => undefined,
      () => undefined,
    ).finally(() => {
      if (this.#tails.get(name) === tail) this.#tails.delete(name);
    });
    this.#tails.set(name, tail);
    return current;
  }
}

function installBrowserGlobals() {
  globalThis.window = new EventTarget();
  globalThis.localStorage = new MemoryStorage();
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      locks: {
        request: async (_name, _options, callback) => callback(),
      },
    },
  });
}

export {
  AUTH_SESSION_EXPIRED_EVENT,
  AuthRefreshTerminalError,
  SerialWebLocks,
  TEST_BACKEND,
  clearAuthSessionIfRequestTokensCurrent,
  clearStoredAuthTokens,
  getStoredAuthTokenSnapshot,
  getStoredAuthTokens,
  getTrustedSessionRecoveryGeneration,
  installBrowserGlobals,
  notifyTrustedSessionRecovered,
  refreshAccessTokenSingleFlight,
  setStoredAuthTokens,
  waitForTrustedSessionReplacement,
};
