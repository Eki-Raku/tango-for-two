import assert from "node:assert/strict";
import test from "node:test";

const TEST_BACKEND = "https://api.fixture.example.test/tenant-a";

process.env.T2_CORE_BACKEND_URL = TEST_BACKEND;

const {
  gameApi,
} = await import("../../../e2e/core-journey-fixture.mjs?auth-storage-contract");

function createPage(storageValues) {
  const requests = [];
  return {
    requests,
    async evaluate(operation, input) {
      const previousLocalStorage = globalThis.localStorage;
      const previousFetch = globalThis.fetch;
      globalThis.localStorage = {
        getItem(key) {
          return storageValues[key] ?? null;
        },
      };
      globalThis.fetch = async (url, init) => {
        requests.push({ url, init });
        return {
          ok: true,
          status: 200,
          async json() {
            return { code: 200, data: { accepted: true } };
          },
        };
      };
      try {
        return await operation(input);
      } finally {
        if (previousLocalStorage === undefined) {
          delete globalThis.localStorage;
        } else {
          globalThis.localStorage = previousLocalStorage;
        }
        globalThis.fetch = previousFetch;
      }
    },
  };
}

function v2Blob(overrides = {}) {
  return JSON.stringify({
    version: 2,
    tokenVersion: 4,
    accessToken: "fixture-access-v2",
    refreshToken: "fixture-refresh-v2",
    sessionId: "fixture-session-v2",
    backendScope: TEST_BACKEND,
    ...overrides,
  });
}

test("shared Golden fixture authorizes the API from a matching T² session", async () => {
  const page = createPage({
    t2_auth_session_v2: v2Blob({ backendScope: `${TEST_BACKEND}/` }),
  });

  await gameApi(page, "/auth/profile");

  assert.equal(page.requests.length, 1);
  assert.equal(
    page.requests[0].init.headers.Authorization,
    "Bearer fixture-access-v2",
  );
});

test("shared Golden fixture rejects v2 credentials owned by another backend base path", async () => {
  const page = createPage({
    t2_auth_session_v2: v2Blob({
      backendScope: "https://api.fixture.example.test/tenant-b",
    }),
  });

  await gameApi(page, "/auth/profile");

  assert.equal(page.requests.length, 1);
  assert.equal(page.requests[0].init.headers.Authorization, undefined);
});

test("shared Golden fixture keeps origin-less v1 credentials fail-closed", async () => {
  const page = createPage({
    t2_auth_session_v1: JSON.stringify({
      version: 1,
      tokenVersion: 7,
      accessToken: "legacy-access-must-not-be-used",
      refreshToken: "legacy-refresh-must-not-be-used",
      sessionId: "legacy-session-must-not-be-used",
    }),
  });

  await gameApi(page, "/auth/profile");

  assert.equal(page.requests.length, 1);
  assert.equal(page.requests[0].init.headers.Authorization, undefined);
});

test("shared Golden fixture rejects malformed or origin-less v2 blobs", async () => {
  for (const raw of [
    "not-json",
    v2Blob({ tokenVersion: 0 }),
    v2Blob({ backendScope: "" }),
  ]) {
    const page = createPage({ t2_auth_session_v2: raw });

    await gameApi(page, "/auth/profile");

    assert.equal(page.requests.length, 1);
    assert.equal(page.requests[0].init.headers.Authorization, undefined);
  }
});
