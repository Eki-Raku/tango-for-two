import assert from "node:assert/strict";
import test from "node:test";
import { selectRoleImageSource } from "../../../app/lib/role-image-source.ts";
import { writeCachedRoleImageUrl } from "../../../app/lib/static-resource-cache.ts";

test("role avatar wins over portrait; empty fields fall through to scoped cached image", () => {
  const values = new Map();
  globalThis.window = { localStorage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) } };
  try {
    const scope = { backendPath: "https://fixture.invalid/api-a", accountId: "synthetic", roleId: 7 };
    writeCachedRoleImageUrl(scope, "/uploads/cached.png");
    assert.equal(selectRoleImageSource(scope, { role_id: 7, avatar_url: "/avatar.png", portrait_url: "/portrait.png" }), "/avatar.png");
    assert.equal(selectRoleImageSource(scope, { role_id: 7, avatar_url: " ", portrait_url: "/portrait.png" }), "/portrait.png");
    assert.equal(selectRoleImageSource(scope, null), "https://fixture.invalid/uploads/cached.png");
    assert.equal(selectRoleImageSource(scope, { role_id: 8, avatar_url: "/other.png" }), "https://fixture.invalid/uploads/cached.png");
    for (const patch of [{ accountId: "other" }, { roleId: 8 }, { backendPath: "https://fixture.invalid/api-b" }])
      assert.equal(selectRoleImageSource({ ...scope, ...patch }, null), "");
  } finally { delete globalThis.window; }
});
