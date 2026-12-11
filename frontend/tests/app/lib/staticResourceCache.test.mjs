import assert from "node:assert/strict";
import test from "node:test";

import {
  buildRoleImageCacheKey,
  clearCachedStaticResourceMetadata,
  readCachedRoleImageUrl,
  sanitizeCacheableUploadUrl,
  writeCachedRoleImageUrl,
} from "../../../app/lib/static-resource-cache.ts";


class MemoryStorage {
  values = new Map();

  get length() {
    return this.values.size;
  }

  getItem(key) {
    return this.values.get(key) ?? null;
  }

  setItem(key, value) {
    this.values.set(key, value);
  }

  removeItem(key) {
    this.values.delete(key);
  }

  key(index) {
    return [...this.values.keys()][index] ?? null;
  }
}


test("role image metadata is isolated by backend, account, and role", () => {
  const first = buildRoleImageCacheKey({ backendPath: "https://one.example/api", accountId: "u-1", roleId: 7 });
  assert.notEqual(first, buildRoleImageCacheKey({ backendPath: "https://two.example/api", accountId: "u-1", roleId: 7 }));
  assert.notEqual(first, buildRoleImageCacheKey({ backendPath: "https://one.example/other-api", accountId: "u-1", roleId: 7 }));
  assert.notEqual(first, buildRoleImageCacheKey({ backendPath: "https://one.example/api", accountId: "u-2", roleId: 7 }));
  assert.notEqual(first, buildRoleImageCacheKey({ backendPath: "https://one.example/api", accountId: "u-1", roleId: 8 }));
});

test("same-origin API bases cannot read or clear each other's cached images", () => {
  const storage = new MemoryStorage();
  const first = { backendPath: "https://game.example/api-a", accountId: "u-1", roleId: 7 };
  const second = { ...first, backendPath: "https://game.example/api-b" };
  writeCachedRoleImageUrl(first, "/uploads/roles/a.png", storage);
  assert.equal(readCachedRoleImageUrl(second, storage), "");
  writeCachedRoleImageUrl(second, "/uploads/roles/b.png", storage);
  clearCachedStaticResourceMetadata(first, storage);
  assert.equal(readCachedRoleImageUrl(second, storage), "https://game.example/uploads/roles/b.png");
  assert.equal(readCachedRoleImageUrl(first, storage), "");
});

test("equivalent normalized backend bases share metadata without deleting unrelated storage", () => {
  const storage = new MemoryStorage();
  const scope = { backendPath: "https://GAME.example/api/", accountId: "u-1", roleId: 7 };
  storage.setItem("user-draft", "keep");
  storage.setItem("t2:static-resource:v1:legacy:other:role:7", "keep legacy metadata");
  writeCachedRoleImageUrl(scope, "/uploads/roles/a.png", storage);
  assert.equal(readCachedRoleImageUrl({ ...scope, backendPath: " https://game.example/api?ignored=yes#fragment " }, storage), "https://game.example/uploads/roles/a.png");
  clearCachedStaticResourceMetadata(scope, storage);
  assert.equal(storage.getItem("user-draft"), "keep");
  assert.equal(storage.getItem("t2:static-resource:v1:legacy:other:role:7"), "keep legacy metadata");
});


test("only Game upload URLs are eligible for persistent metadata caching", () => {
  assert.equal(
    sanitizeCacheableUploadUrl("/uploads/roles/r-1.png", "https://game.example/api"),
    "https://game.example/uploads/roles/r-1.png",
  );
  assert.equal(
    sanitizeCacheableUploadUrl("https://game.example/uploads/accounts/a.png", "https://game.example/api"),
    "https://game.example/uploads/accounts/a.png",
  );
  assert.equal(sanitizeCacheableUploadUrl("https://images.example/r.png", "https://game.example/api"), "");
  assert.equal(sanitizeCacheableUploadUrl("blob:temporary", "https://game.example/api"), "");
  assert.equal(sanitizeCacheableUploadUrl("data:image/png;base64,abc", "https://game.example/api"), "");
});


test("cached role image metadata round-trips without exposing another scope", () => {
  const storage = new MemoryStorage();
  const scope = { backendPath: "https://game.example/api", accountId: "u-1", roleId: 7 };
  const otherScope = { ...scope, accountId: "u-2" };

  writeCachedRoleImageUrl(scope, "/uploads/roles/r-1.png", storage);

  assert.equal(readCachedRoleImageUrl(scope, storage), "https://game.example/uploads/roles/r-1.png");
  assert.equal(readCachedRoleImageUrl(otherScope, storage), "");

  clearCachedStaticResourceMetadata(scope, storage);
  assert.equal(readCachedRoleImageUrl(scope, storage), "");
});
