import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  clearPersistentPrivateAssetScopes,
  readPersistentPrivateAssetBlob,
  resolveScopedAssetUrl,
  writePersistentPrivateAssetBlob,
} from "../../../app/lib/private-assets.ts";

const source = readFileSync(
  new URL("../../../app/lib/private-assets.ts", import.meta.url),
  "utf8",
);

class MemoryCache {
  values = new Map();

  async match(request) {
    return this.values.get(String(request.url || request))?.clone();
  }

  async put(request, response) {
    this.values.set(String(request.url || request), response.clone());
  }

  async keys() {
    return [...this.values.keys()].map((url) => new Request(url));
  }

  async delete(request) {
    return this.values.delete(String(request.url || request));
  }
}

class MemoryCacheStorage {
  caches = new Map();

  async open(name) {
    if (!this.caches.has(name)) this.caches.set(name, new MemoryCache());
    return this.caches.get(name);
  }

  async keys() {
    return [...this.caches.keys()];
  }

  async delete(name) {
    return this.caches.delete(name);
  }
}

test("private image bytes persist by backend and account scope without storing credentials", async () => {
  const storage = new MemoryCacheStorage();
  const reference = "/api/assets/00000000-0000-0000-0000-000000000041";
  const image = new Blob(["cached-image"], { type: "image/png" });

  await writePersistentPrivateAssetBlob(
    reference,
    "https://BACKEND.example/",
    "account-a",
    image,
    storage,
  );

  const cached = await readPersistentPrivateAssetBlob(
    reference,
    "https://backend.example",
    "account-a",
    storage,
  );
  const otherAccount = await readPersistentPrivateAssetBlob(
    reference,
    "https://backend.example",
    "account-b",
    storage,
  );

  assert.equal(await cached?.text(), "cached-image");
  assert.equal(cached?.type, "image/png");
  assert.equal(otherAccount, null);
  assert.equal([...storage.caches.keys()].some((name) => name.includes("account-a")), false);
});

test("private asset caches stay bounded in memory and persistent storage", () => {
  assert.match(source, /PRIVATE_ASSET_CACHE_MAX_ENTRIES = 192/);
  assert.match(source, /PRIVATE_ASSET_MEMORY_MAX_ENTRIES = 192/);
  assert.match(source, /while \(scopedAssetCache\.size > PRIVATE_ASSET_MEMORY_MAX_ENTRIES\)/);
});

test("private persistent cache cleanup removes all Game asset scopes", async () => {
  const storage = new MemoryCacheStorage();
  const image = new Blob(["cached-image"], { type: "image/webp" });

  await writePersistentPrivateAssetBlob(
    "/api/assets/00000000-0000-0000-0000-000000000051",
    "https://backend.example",
    "account-a",
    image,
    storage,
  );
  await storage.open("unrelated-cache");

  await clearPersistentPrivateAssetScopes(storage);

  assert.deepEqual(await storage.keys(), ["unrelated-cache"]);
});

test("scoped resolver restores a private image from persistent cache without network", async () => {
  const storage = new MemoryCacheStorage();
  const originalCaches = globalThis.caches;
  const originalCreate = URL.createObjectURL;
  globalThis.caches = storage;
  URL.createObjectURL = () => "blob:persistent-hit";
  try {
    const reference = "/api/assets/00000000-0000-0000-0000-000000000061";
    await writePersistentPrivateAssetBlob(
      reference,
      "https://backend.example",
      "account-persistent",
      new Blob(["persistent-image"], { type: "image/png" }),
      storage,
    );
    let requestCount = 0;
    const resolved = await resolveScopedAssetUrl(
      reference,
      "https://backend.example",
      "account-persistent",
      async () => {
        requestCount += 1;
        throw new Error("network should not be used");
      },
    );

    assert.equal(resolved, "blob:persistent-hit");
    assert.equal(requestCount, 0);
  } finally {
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
    URL.createObjectURL = originalCreate;
  }
});
