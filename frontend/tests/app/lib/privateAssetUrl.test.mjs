import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";


class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}


test("private asset fetch attaches Bearer while public assets stay anonymous", async () => {
  globalThis.localStorage = new MemoryStorage();
  globalThis.window = new EventTarget();
  const { setStoredAuthTokens } = await import("../../../app/lib/auth-tokens.ts");
  const { fetchAssetBlob } = await import("../../../app/lib/private-assets.ts");
  setStoredAuthTokens({
    accessToken: "asset-access-token",
    refreshToken: "asset-refresh-token",
    sessionId: "asset-session",
  }, "https://backend.example");
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, init });
    return new Response(new Blob(["image"], { type: "image/png" }), {
      status: 200,
      headers: { "Content-Type": "image/png" },
    });
  };

  await fetchAssetBlob("/api/assets/00000000-0000-0000-0000-000000000001", "https://backend.example", fetchImpl);
  await fetchAssetBlob("/public-assets/00000000-0000-0000-0000-000000000002", "https://backend.example", fetchImpl);
  await fetchAssetBlob("https://evil.example/api/assets/00000000-0000-0000-0000-000000000003", "https://backend.example", fetchImpl);

  assert.equal(requests[0].url, "https://backend.example/api/assets/00000000-0000-0000-0000-000000000001");
  assert.equal(requests[0].init.headers.Authorization, "Bearer asset-access-token");
  assert.equal(requests[1].init.headers.Authorization, undefined);
  assert.equal(requests[2].init.headers.Authorization, undefined);
});

test("opaque native media references never resolve or fall back to an HTTP asset request", async () => {
  const { resolveAssetUrl } = await import("../../../app/lib/runtime-config.ts");
  const { fetchAssetBlob, resolveScopedAssetUrl } = await import("../../../app/lib/private-assets.ts");
  const backend = "https://backend.example";
  const localReference = `t2-local-media:${"a".repeat(64)}`;
  const requests = [];
  const fetchImpl = async url => {
    requests.push(url);
    return new Response("image", { headers: { "Content-Type": "image/png" } });
  };

  assert.equal(resolveAssetUrl(localReference, backend), "");
  await assert.rejects(fetchAssetBlob(` ${localReference} `, backend, fetchImpl), /local media unavailable/);
  await assert.rejects(resolveScopedAssetUrl(localReference, backend, "asset-owner", fetchImpl), /local media unavailable/);
  assert.deepEqual(requests, []);

  assert.equal(resolveAssetUrl("/uploads/avatar.png", backend), `${backend}/uploads/avatar.png`);
  assert.equal(resolveAssetUrl("https://cdn.example/avatar.png", backend), "https://cdn.example/avatar.png");
});


test("private asset hook owns blob revocation and session/backend invalidation", () => {
  const source = readFileSync(new URL("../../../app/lib/private-assets.ts", import.meta.url), "utf8");
  assert.match(source, /URL\.revokeObjectURL\(objectUrl\)/);
  assert.match(source, /AUTH_SESSION_CHANGED_EVENT/);
  assert.doesNotMatch(source, /AUTH_TOKEN_CHANGED_EVENT/);
  assert.doesNotMatch(source, /window\.addEventListener\("app-config-changed"/);
  assert.match(source, /\[backendPath, reference, sessionKey, authGeneration\]/);
  assert.match(source, /refreshAccessTokenSingleFlight\(backendPath\)/);
  assert.match(source, /resolveScopedAssetUrl\(/);
  assert.match(source, /if \(!normalizedSessionKey\)[\s\S]*void fetchAssetBlob/);
});

test("scoped resolver caches avatar and background by backend account and reference", async () => {
  globalThis.localStorage = new MemoryStorage();
  globalThis.window = new EventTarget();
  const created = [];
  const revoked = [];
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => {
    const value = `blob:scoped-${created.length + 1}`;
    created.push(value);
    return value;
  };
  URL.revokeObjectURL = (value) => revoked.push(value);
  try {
    const { clearPrivateAssetScope, resolveScopedAssetUrl } = await import("../../../app/lib/private-assets.ts");
    const requests = [];
    const fetchImpl = async (url) => {
      requests.push(url);
      return new Response(new Blob(["image"], { type: "image/png" }), {
        status: 200,
        headers: { "Content-Type": "image/png" },
      });
    };
    const avatar = "/api/assets/00000000-0000-0000-0000-000000000021";
    const background = "/api/assets/00000000-0000-0000-0000-000000000022";

    const avatarUrl = await resolveScopedAssetUrl(avatar, "https://BACKEND.example/", "account-a", fetchImpl);
    const backgroundUrl = await resolveScopedAssetUrl(background, "https://BACKEND.example/", "account-a", fetchImpl);
    const cachedAvatar = await resolveScopedAssetUrl(avatar, "https://backend.example", "account-a", fetchImpl);
    const otherAccount = await resolveScopedAssetUrl(avatar, "https://backend.example", "account-b", fetchImpl);

    assert.equal(avatarUrl, cachedAvatar);
    assert.notEqual(avatarUrl, backgroundUrl);
    assert.notEqual(avatarUrl, otherAccount);
    assert.equal(requests.length, 3);
    clearPrivateAssetScope("https://backend.example", "account-a");
    assert.deepEqual(new Set(revoked), new Set([avatarUrl, backgroundUrl]));
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});

test("concurrent scoped private asset resolution is singleflight and revokes once", async () => {
  globalThis.localStorage = new MemoryStorage();
  globalThis.window = new EventTarget();
  const created = [];
  const revoked = [];
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => {
    const value = `blob:singleflight-${created.length + 1}`;
    created.push(value);
    return value;
  };
  URL.revokeObjectURL = (value) => revoked.push(value);
  try {
    const {
      clearAllPrivateAssetScopes,
      clearPrivateAssetScope,
      resolveScopedAssetUrl,
    } = await import("../../../app/lib/private-assets.ts");
    clearAllPrivateAssetScopes();
    revoked.length = 0;
    let release;
    let requestCount = 0;
    const response = new Promise((resolve) => {
      release = () => resolve(new Response(new Blob(["image"], { type: "image/png" }), {
        status: 200,
        headers: { "Content-Type": "image/png" },
      }));
    });
    const fetchImpl = async () => {
      requestCount += 1;
      return response;
    };
    const reference = "/api/assets/00000000-0000-0000-0000-000000000025";

    const first = resolveScopedAssetUrl(
      reference,
      "https://backend.example",
      "account-singleflight",
      fetchImpl,
    );
    const second = resolveScopedAssetUrl(
      reference,
      "https://backend.example/",
      "account-singleflight",
      fetchImpl,
    );
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(requestCount, 1);
    release();

    const [firstUrl, secondUrl] = await Promise.all([first, second]);
    assert.equal(firstUrl, secondUrl);
    assert.equal(created.length, 1);
    clearPrivateAssetScope("https://backend.example", "account-singleflight");
    assert.deepEqual(revoked, [firstUrl]);
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});

test("aborted stale scoped fetch cannot publish or replace the new session asset", async () => {
  globalThis.localStorage = new MemoryStorage();
  globalThis.window = new EventTarget();
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  let created = 0;
  URL.createObjectURL = () => `blob:race-${++created}`;
  URL.revokeObjectURL = () => undefined;
  try {
    const { clearAllPrivateAssetScopes, resolveScopedAssetUrl } = await import("../../../app/lib/private-assets.ts");
    clearAllPrivateAssetScopes();
    let releaseStale;
    const staleResponse = new Promise((resolve) => {
      releaseStale = () => resolve(new Response(new Blob(["stale"], { type: "image/png" }), {
        status: 200,
        headers: { "Content-Type": "image/png" },
      }));
    });
    const fetchImpl = async (url) => {
      if (String(url).includes("00031")) return staleResponse;
      return new Response(new Blob(["fresh"], { type: "image/png" }), {
        status: 200,
        headers: { "Content-Type": "image/png" },
      });
    };
    const staleController = new AbortController();
    const stale = resolveScopedAssetUrl(
      "/api/assets/00000000-0000-0000-0000-000000000031",
      "https://backend.example",
      "account-old",
      fetchImpl,
      staleController.signal,
    );
    const staleRejected = assert.rejects(stale, /abort/i);
    staleController.abort();
    const fresh = await resolveScopedAssetUrl(
      "/api/assets/00000000-0000-0000-0000-000000000032",
      "https://backend.example",
      "account-new",
      fetchImpl,
    );
    releaseStale();

    await staleRejected;
    assert.equal(fresh, "blob:race-1");
    assert.equal(created, 1);
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});

test("runtime persistence never writes avatar background or blob URLs", async () => {
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  globalThis.window = Object.assign(new EventTarget(), {
    location: { protocol: "http:", hostname: "localhost" },
  });
  const classes = new Set();
  globalThis.document = {
    cookie: "",
    documentElement: {
      dataset: {},
      classList: {
        add: (...values) => values.forEach((value) => classes.add(value)),
        remove: (...values) => values.forEach((value) => classes.delete(value)),
        contains: (value) => classes.has(value),
      },
      style: {},
    },
  };
  const { persistRuntimeConfig } = await import("../../../app/lib/runtime-config.ts");

  persistRuntimeConfig({
    avatarUrl: "blob:private-avatar",
    chatBackgroundUrl: "blob:private-background",
  });

  assert.equal(storage.getItem("avatar_url"), null);
  assert.equal(storage.getItem("chat_background_url"), null);
  assert.equal([...storage.values.values()].some((value) => value.startsWith("blob:")), false);
});

test("immediate remount of the same asset does not reuse an aborted request", async () => {
  globalThis.localStorage = new MemoryStorage();
  globalThis.window = new EventTarget();
  const { clearAllPrivateAssetScopes, resolveScopedAssetUrl } = await import("../../../app/lib/private-assets.ts");
  clearAllPrivateAssetScopes();
  const controller = new AbortController();
  let fetched = 0;
  const fetchImpl = async () => {
    fetched += 1;
    return new Response(new Blob(["fresh"], { type: "image/png" }), { headers: { "Content-Type": "image/png" } });
  };
  const args = ["/api/assets/00000000-0000-0000-0000-000000000099", "https://backend.example", "same-session", fetchImpl];
  const first = resolveScopedAssetUrl(...args, controller.signal);
  const rejected = assert.rejects(first, /abort/i);
  controller.abort();
  const remounted = await resolveScopedAssetUrl(...args);
  await rejected;
  assert.match(remounted, /^blob:/);
  assert.equal(fetched, 1);
  clearAllPrivateAssetScopes();
});
