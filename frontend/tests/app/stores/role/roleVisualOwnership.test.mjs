import assert from "node:assert/strict";
import test from "node:test";
import { createStore } from "zustand/vanilla";
import { roleApi } from "../../../../app/lib/api.ts";
import { createRoleVisualActions } from "../../../../app/stores/role/roleStoreVisualActions.ts";
import { CacheManager } from "../../../../app/stores/utils.ts";

function fixture() {
  const role = id => ({ role_id: id, role_name: `角色 ${id}`, visual_reference_urls: [`old-${id}`] });
  const a = role(1), b = role(2), cache = new CacheManager();
  let sessionCurrent = true;
  const store = createStore(() => ({ currentRole: a, loadedSnapshot: a, requestedRoleId: 1, notice: "", error: null }));
  const actions = createRoleVisualActions({
    ensureRoleSessionScope: () => ({ key: "synthetic", generation: 1 }),
    roleSessionIsCurrent: () => sessionCurrent,
    getCacheKey: id => `role-${id}`, getRolesCacheKey: () => "roles",
    cacheManager: cache, subscribe: store.subscribe,
  }, store.setState, store.getState);
  cache.set("role-1", a); cache.set("role-2", b); cache.set("roles", [a, b]);
  const result = { visual_reference_urls: ["new-1"], visual_reference_evidence: [] };
  return { a, b, cache, store, actions, result, expire: () => { sessionCurrent = false; } };
}

for (const [action, api, args] of [
  ["uploadRoleVisualReference", "uploadVisualReference", [1, new Blob(["synthetic"]) ]],
  ["deleteRoleVisualReference", "deleteVisualReference", [1, "old-1"]],
]) {
  for (const outcome of ["success", "failure", "aba", "session", "current"]) {
    test(`${action}: ${outcome} preserves view and cache ownership`, async () => {
      const f = fixture(), original = roleApi[api];
      let resolve, reject;
      roleApi[api] = () => new Promise((yes, no) => { resolve = yes; reject = no; });
      try {
        const pending = f.actions[action](...args);
        if (outcome === "session") f.expire();
        else if (outcome !== "current") {
          f.store.setState({ currentRole: f.b, loadedSnapshot: f.b, requestedRoleId: 2, notice: "B 当前反馈", error: { message: "B 当前错误" } });
          if (outcome === "aba") f.store.setState({ currentRole: f.a, loadedSnapshot: f.a, requestedRoleId: 1, notice: "A 新页面反馈" });
        }
        const before = f.store.getState();
        if (outcome === "failure") reject(new Error("A 旧请求失败")); else resolve(f.result);
        if (outcome === "failure" || outcome === "session") await assert.rejects(pending);
        else assert.deepEqual(await pending, f.result);
        const after = f.store.getState();
        if (outcome === "current") {
          assert.deepEqual(after.currentRole.visual_reference_urls, ["new-1"]);
          assert.deepEqual(after.loadedSnapshot.visual_reference_urls, ["new-1"]);
          assert.equal(f.cache.get("role-1").role_id, 1);
          assert.equal(after.notice, "参考图已更新");
          assert.equal(f.cache.get("roles"), undefined);
        } else {
          assert.equal(after.currentRole, before.currentRole);
          assert.equal(after.loadedSnapshot, before.loadedSnapshot);
          assert.equal(after.notice, before.notice);
          assert.equal(after.error, before.error);
          assert.equal(f.cache.get("role-2"), f.b, "不能把 B 内容写到 A 的缓存键");
          if (outcome === "success" || outcome === "aba") assert.equal(f.cache.get("role-1"), undefined, "旧页面成功只使其正确缓存失效");
          else assert.equal(f.cache.get("role-1"), f.a);
        }
      } finally { roleApi[api] = original; }
    });
  }
}

for (const [action, api, args] of [
  ["refreshRoleMedia", "fetchDetail", [1]],
  ["uploadRoleImages", "uploadImages", [1, new File(["synthetic"], "p.png"), new File(["synthetic"], "a.png"), { mediaRevision: 0 }]],
]) {
  for (const outcome of ["current", "aba", "session"]) {
    test(`${action}: ${outcome} cannot replace another view or unsaved core text`, async () => {
      const f = fixture(), original = roleApi[api];
      f.store.setState({ currentRole: { ...f.a, role_background: "未保存正文", media_revision: 0 }, loadRoles: async () => {} });
      let resolve;
      roleApi[api] = () => new Promise(yes => { resolve = yes; });
      try {
        const pending = f.actions[action](...args);
        if (outcome === "session") f.expire();
        if (outcome === "aba") {
          f.store.setState({ currentRole: f.b, loadedSnapshot: f.b, requestedRoleId: 2 });
          f.store.setState({ currentRole: f.a, loadedSnapshot: f.a, requestedRoleId: 1, notice: "新页面" });
        }
        const before = f.store.getState();
        resolve({ role_id: 1, role_background: "旧服务器正文", portrait_url: "p", avatar_url: "a", media_revision: 1, original_url: "private", original_asset_id: "source" });
        await pending;
        const after = f.store.getState();
        if (outcome === "current") {
          assert.equal(after.currentRole.avatar_url, "a");
          assert.equal(after.currentRole.role_background, "未保存正文", "媒体刷新保留尚未保存的正文");
          assert.equal(after.loadedSnapshot.media_revision, 1);
        } else {
          assert.equal(after.currentRole, before.currentRole);
          assert.equal(after.notice, before.notice);
          if (outcome === "aba") assert.equal(f.cache.get("role-1"), undefined);
        }
      } finally { roleApi[api] = original; }
    });
  }
}
