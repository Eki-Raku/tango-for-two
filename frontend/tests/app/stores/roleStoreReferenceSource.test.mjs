import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { readSourceFamily } from "../../helpers/readSourceFamily.mjs";

const source = readSourceFamily(new URL("../../../app/stores/roleStore.ts", import.meta.url), "utf8");

test("role store updates reference URLs without routing them through basic role save", () => {
  assert.match(source, /uploadRoleVisualReference: \(roleId: number, file: File\) => Promise<RoleVisualReferencesResponse>/);
  assert.match(source, /deleteRoleVisualReference: \(roleId: number, url: string\) => Promise<RoleVisualReferencesResponse>/);
  assert.match(source, /roleApi\.uploadVisualReference\(roleId, file\)/);
  assert.match(source, /roleApi\.deleteVisualReference\(roleId, url\)/);
  assert.match(source, /visual_reference_urls: result\.visual_reference_urls/);
  assert.match(source, /visual_reference_evidence: result\.visual_reference_evidence/);
  assert.match(source, /notice: "参考图已更新"/);
});

function createVisualActionsFixture(uploadImages) {
  const input = readFileSync(new URL("../../../app/stores/role/roleStoreVisualActions.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(input, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {}, listeners = new Set(), loadedRoles = [];
  const oldRole = { role_id: 42, original_asset_id: "old-original", portrait_url: "/old-portrait", avatar_url: "/old-avatar" };
  let sessionCurrent = true;
  let state = { currentRole: oldRole, loadedSnapshot: oldRole, requestedRoleId: 42,
    loadRoles: async role => { loadedRoles.push(role); } };
  const set = patch => { state = { ...state, ...patch }; listeners.forEach(listener => listener()); };
  const dependencies = {
    "~/lib/api": { roleApi: { uploadImages } },
    "~/lib/api-error": { errorUserMessage: error => error.message },
  };
  new Function("require", "exports", compiled)(name => {
    assert.ok(Object.hasOwn(dependencies, name), `unexpected dependency: ${name}`);
    return dependencies[name];
  }, exports);
  const actions = exports.createRoleVisualActions({
    ensureRoleSessionScope: () => ({ key: "synthetic-session", generation: 1 }),
    roleSessionIsCurrent: () => sessionCurrent,
    getCacheKey: role => `role:${role}`, getRolesCacheKey: () => "roles",
    cacheManager: { invalidate() {}, set() {} },
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
  }, set, () => state);
  return { actions, oldRole, loadedRoles, state: () => state, set,
    changeSession: () => { sessionCurrent = false; }, listeners };
}

const currentReceipt = () => ({ role_id: 42, original_asset_id: "later-original", original_url: "/api/assets/later-original",
  portrait_url: "/later-portrait", avatar_url: "/later-avatar", media_revision: 8 });
const image = () => new File(["synthetic"], "image.png", { type: "image/png" });

test("manual image upload returns the server's confirmed current pair for recovery decisions", async () => {
  const receipt = currentReceipt();
  const fixture = createVisualActionsFixture(async () => receipt);
  const result = await fixture.actions.uploadRoleImages(42, image(), image(), { originalAssetId: "old-original" });
  assert.equal(result, receipt);
  assert.equal(fixture.state().currentRole.original_asset_id, "later-original");
  assert.equal(fixture.state().currentRole.portrait_url, receipt.portrait_url);
  assert.equal(fixture.state().currentRole.avatar_url, receipt.avatar_url);
  assert.equal(fixture.state().loadedSnapshot.media_revision, 8);
  assert.deepEqual(fixture.loadedRoles, [42]);
  assert.equal(fixture.listeners.size, 0);
});

test("late upload from an expired account yields no receipt and cannot update current media", async () => {
  let finish;
  const fixture = createVisualActionsFixture(() => new Promise(resolve => { finish = resolve; }));
  const pending = fixture.actions.uploadRoleImages(42, image(), image());
  fixture.changeSession();
  finish(currentReceipt());
  assert.equal(await pending, undefined);
  assert.equal(fixture.state().currentRole, fixture.oldRole);
  assert.deepEqual(fixture.loadedRoles, []);
  assert.equal(fixture.listeners.size, 0);
});

test("same-account upload retains its receipt without overwriting a different role view", async () => {
  let finish;
  const fixture = createVisualActionsFixture(() => new Promise(resolve => { finish = resolve; }));
  const pending = fixture.actions.uploadRoleImages(42, image(), image());
  const otherRole = { role_id: 43, avatar_url: "/other-avatar" };
  fixture.set({ currentRole: otherRole, loadedSnapshot: otherRole, requestedRoleId: 43 });
  const receipt = currentReceipt();
  finish(receipt);
  assert.equal(await pending, receipt);
  assert.equal(fixture.state().currentRole, otherRole);
  assert.deepEqual(fixture.loadedRoles, []);
  assert.equal(fixture.listeners.size, 0);
});
