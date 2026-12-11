import assert from "node:assert/strict";
import test from "node:test";

import {
  createAccountOwnerKey,
  createAccountSessionKey,
  selectCurrentAuthSessionId,
} from "../../../app/lib/account-scope.ts";

const identity = (overrides = {}) => ({
  backendPath: "HTTPS://API.GAME.EXAMPLE///",
  accountId: " account-a ",
  sessionId: " session-a ",
  ...overrides,
});

test("account owner key normalizes backend and excludes the server session", () => {
  const firstLogin = createAccountOwnerKey(identity());
  const secondLogin = createAccountOwnerKey(identity({ sessionId: "session-b" }));

  assert.equal(firstLogin, JSON.stringify(["https://api.game.example", "account-a"]));
  assert.equal(secondLogin, firstLogin);
  assert.equal(createAccountOwnerKey(identity({ accountId: "" })), "");
});

test("account session key adds the real server session without using credentials", () => {
  const firstSession = createAccountSessionKey(identity());
  const secondSession = createAccountSessionKey(identity({ sessionId: "session-b" }));

  assert.equal(
    firstSession,
    JSON.stringify(["https://api.game.example", "account-a", "session-a"]),
  );
  assert.notEqual(secondSession, firstSession);
  assert.equal(createAccountSessionKey(identity({ sessionId: "" })), "");
  assert.equal(
    createAccountSessionKey({ ...identity(), accessToken: "rotated-token" }),
    firstSession,
  );
});

test("the auth-store selector changes only when the real server session changes", async () => {
  class MemoryStorage {
    values = new Map();
    getItem(key) { return this.values.get(key) ?? null; }
    setItem(key, value) { this.values.set(key, String(value)); }
    removeItem(key) { this.values.delete(key); }
  }
  globalThis.localStorage = new MemoryStorage();
  globalThis.window = new EventTarget();
  globalThis.window.location = { protocol: "https:", hostname: "app.game.example" };
  globalThis.document = {
    cookie: "",
    documentElement: {
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      dataset: {},
      style: { setProperty() {} },
    },
  };
  globalThis.fetch = async () => new Response(JSON.stringify({
    backendPath: "https://api.game.example",
  }), { status: 200, headers: { "Content-Type": "application/json" } });
  const { setStoredAuthTokens } = await import("../../../app/lib/auth-tokens.ts");
  const { loadRuntimeConfig } = await import("../../../app/lib/runtime-config.ts");
  await loadRuntimeConfig();

  setStoredAuthTokens({ accessToken: "access-a", refreshToken: "refresh-a", sessionId: "session-a" });
  const first = selectCurrentAuthSessionId({ accessToken: "access-a", refreshToken: "refresh-a" });
  setStoredAuthTokens({ accessToken: "rotated-a", refreshToken: "rotated-refresh-a", sessionId: "session-a" });
  const rotated = selectCurrentAuthSessionId({ accessToken: "rotated-a", refreshToken: "rotated-refresh-a" });
  setStoredAuthTokens({ accessToken: "access-b", refreshToken: "refresh-b", sessionId: "session-b" });
  const nextSession = selectCurrentAuthSessionId({ accessToken: "access-b", refreshToken: "refresh-b" });

  assert.equal(first, "session-a");
  assert.equal(rotated, first);
  assert.equal(nextSession, "session-b");
  delete globalThis.window;
  delete globalThis.localStorage;
  delete globalThis.fetch;
  delete globalThis.document;
});
