import assert from "node:assert/strict";
import test from "node:test";

import {
  AUTH_TOKEN_BLOB_STORAGE_KEY,
  AUTH_SESSION_CHANGED_EVENT,
  AUTH_TOKEN_CHANGED_EVENT,
  getStoredAuthTokens,
  setStoredAuthTokens,
} from "../../../app/lib/auth-tokens.ts";

const TEST_BACKEND_A = "https://api-a.game.example/service";
const TEST_BACKEND_B = "https://api-b.game.example";

class MemoryStorage {
  values = new Map();
  setCalls = [];
  failSet = false;
  onGet = null;

  getItem(key) {
    const value = this.values.get(key) ?? null;
    this.onGet?.(key);
    return value;
  }

  setItem(key, value) {
    this.setCalls.push([key, String(value)]);
    if (this.failSet) throw new Error("storage write failed");
    this.values.set(key, String(value));
  }

  removeItem(key) {
    this.values.delete(key);
  }
}

test.beforeEach(() => {
  globalThis.window = new EventTarget();
  globalThis.localStorage = new MemoryStorage();
});

test.afterEach(() => {
  delete globalThis.window;
  delete globalThis.localStorage;
});

test("an invalid token read cannot delete a valid session committed after its storage snapshot", () => {
  localStorage.values.set(AUTH_TOKEN_BLOB_STORAGE_KEY, "{invalid-json");
  let interleaved = false;
  localStorage.onGet = (key) => {
    if (interleaved || key !== AUTH_TOKEN_BLOB_STORAGE_KEY) return;
    interleaved = true;
    localStorage.onGet = null;
    setStoredAuthTokens({
      accessToken: "new-access",
      refreshToken: "",
      sessionId: "new-session",
    }, TEST_BACKEND_A);
  };

  assert.equal(getStoredAuthTokens(TEST_BACKEND_A).sessionId, "");
  assert.equal(interleaved, true);
  assert.equal(
    JSON.parse(localStorage.getItem(AUTH_TOKEN_BLOB_STORAGE_KEY)).sessionId,
    "new-session",
  );
});

test("browser session update performs one atomic write without the refresh secret", () => {
  const tokens = setStoredAuthTokens({
    accessToken: "access-v2",
    refreshToken: "fixture-refresh-secret",
    sessionId: "session-v2",
  }, TEST_BACKEND_A);

  assert.equal(tokens.tokenVersion, 1);
  assert.equal(tokens.refreshToken, "");
  assert.deepEqual(localStorage.setCalls.map(([key]) => key), [AUTH_TOKEN_BLOB_STORAGE_KEY]);
  assert.equal(JSON.parse(localStorage.setCalls[0][1]).refreshToken, undefined);

  localStorage.setCalls.length = 0;
  const rotated = setStoredAuthTokens({
    accessToken: "access-v3",
    refreshToken: "",
    sessionId: "session-v2",
  }, TEST_BACKEND_A);
  assert.equal(rotated.tokenVersion, 2);
  assert.deepEqual(localStorage.setCalls.map(([key]) => key), [AUTH_TOKEN_BLOB_STORAGE_KEY]);
});

test("token commit hook runs after storage succeeds and before change events", () => {
  const order = [];
  window.addEventListener(AUTH_TOKEN_CHANGED_EVENT, () => order.push("token-event"));
  window.addEventListener(AUTH_SESSION_CHANGED_EVENT, () => order.push("session-event"));

  setStoredAuthTokens({
    accessToken: "recovered-access",
    refreshToken: "",
    sessionId: "recovered-session",
  }, TEST_BACKEND_A, {
    beforeChangeEvents: () => {
      assert.equal(
        JSON.parse(localStorage.getItem(AUTH_TOKEN_BLOB_STORAGE_KEY)).sessionId,
        "recovered-session",
      );
      order.push("commit-hook");
    },
  });

  assert.deepEqual(order, ["commit-hook", "token-event", "session-event"]);

  localStorage.failSet = true;
  let failedHookCalls = 0;
  assert.throws(() => setStoredAuthTokens({
    accessToken: "must-not-commit",
    refreshToken: "",
    sessionId: "must-not-commit",
  }, TEST_BACKEND_A, {
    beforeChangeEvents: () => {
      failedHookCalls += 1;
    },
  }), /storage write failed/);
  assert.equal(failedHookCalls, 0);
});

test("versioned token storage binds rotations to one normalized backend base path", () => {
  setStoredAuthTokens({
    accessToken: "access-a-1",
    refreshToken: "",
    sessionId: "session-a",
  }, TEST_BACKEND_A);
  const rotated = setStoredAuthTokens({
    accessToken: "access-a-2",
    refreshToken: "",
    sessionId: "session-a",
  }, "https://api-a.game.example/service/");

  assert.equal(rotated.tokenVersion, 2);
  assert.equal(getStoredAuthTokens(TEST_BACKEND_A).accessToken, "access-a-2");
  assert.equal(getStoredAuthTokens("https://api-a.game.example/other-path").accessToken, "");
  assert.deepEqual(getStoredAuthTokens(TEST_BACKEND_B), {
    accessToken: "",
    refreshToken: "",
    sessionId: "",
    tokenVersion: 0,
  });
  const stored = JSON.parse(localStorage.getItem(AUTH_TOKEN_BLOB_STORAGE_KEY));
  assert.equal(stored.version, 2);
  assert.equal(stored.backendScope, "https://api-a.game.example/service");
});
