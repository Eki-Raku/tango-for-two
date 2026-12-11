import assert from "node:assert/strict";
import test from "node:test";

class MemoryStorage {
  values = new Map();

  get length() { return this.values.size; }
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
  key(index) { return [...this.values.keys()][index] ?? null; }
}

const storage = new MemoryStorage();
globalThis.localStorage = storage;
globalThis.window = Object.assign(new EventTarget(), {
  localStorage: storage,
  location: { protocol: "http:", hostname: "localhost" },
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
});
globalThis.document = {
  cookie: "",
  documentElement: {
    classList: { add() {}, remove() {}, toggle() {} },
    dataset: {},
    style: { setProperty() {} },
  },
};
globalThis.fetch = async (url) => {
  if (String(url).endsWith("/t2-config.json")) {
    return new Response(JSON.stringify({ backendPath: "https://api.game.example" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  return new Response("{}", { status: 404 });
};

const { api, roleApi } = await import("../../../app/lib/api.ts");
const { getRuntimeConfig, loadRuntimeConfig, persistRuntimeConfig } = await import("../../../app/lib/runtime-config.ts");
const { setStoredAuthTokens } = await import("../../../app/lib/auth-tokens.ts");
const { useAuthStore } = await import("../../../app/stores/authStore.ts");
const { useRoleStore, invalidateImportedRole } = await import("../../../app/stores/roleStore.ts");
const { ApiError } = await import("../../../app/lib/api-error.ts");
await loadRuntimeConfig();

const details = new Map([
  [101, { role_id: 101, role_name: "甲", companion_name: "我", event_deltas: [] }],
  [102, { role_id: 102, role_name: "乙", companion_name: "我", event_deltas: [] }],
  [103, { role_id: 103, role_name: "丙", companion_name: "我", event_deltas: [] }],
]);

const originalFetchDetail = roleApi.fetchDetail;
const originalDelete = roleApi.delete;
const originalSaveLocalConfig = api.saveLocalConfig;
const originalSaveRole = roleApi.save;
const originalFetchList = roleApi.fetchList;

function resetStore(activeRoleId = 101) {
  storage.values.clear();
  setStoredAuthTokens({ accessToken: "access", refreshToken: "refresh", sessionId: "role-activation-session" });
  useAuthStore.setState({
    user: { user_id: "account-a", user_name: "account-a" },
    accessToken: "access",
    refreshToken: "refresh",
    isAuthenticated: true,
    hydrated: true,
    status: "authenticated",
    error: null,
  });
  persistRuntimeConfig({
    backendPath: "https://api.game.example",
    roleId: activeRoleId,
    roleName: details.get(activeRoleId)?.role_name || "甲",
  });
  useRoleStore.setState({
    roles: [...details.values()],
    currentRole: details.get(activeRoleId),
    loadedSnapshot: details.get(activeRoleId),
    selectedRoleId: activeRoleId,
    loadedRoleId: activeRoleId,
    requestedRoleId: activeRoleId,
    loadedRoleList: true,
    relationshipState: null,
    relationshipSummary: "",
    error: null,
    notice: "",
  });
}

test.after(() => {
  roleApi.fetchDetail = originalFetchDetail;
  roleApi.delete = originalDelete;
  api.saveLocalConfig = originalSaveLocalConfig;
  roleApi.save = originalSaveRole;
  roleApi.fetchList = originalFetchList;
});

test("new role takes its safe long ID from the server and sends no draft ID", async () => {
  resetStore();
  roleApi.fetchList = async () => [...details.values()];
  roleApi.fetchDetail = async id => details.get(id);
  await useRoleStore.getState().loadRoles(101);
  useRoleStore.getState().createRole();
  assert.equal(useRoleStore.getState().currentRole.role_id, 0);
  let submitted;
  const serverId = 999999999999999;
  roleApi.save = async payload => {
    submitted = payload;
    roleApi.fetchList = async () => [...details.values(), { ...payload, role_id: serverId }];
    return { ...useRoleStore.getState().currentRole, ...payload, role_id: serverId, profile_revision: 1 };
  };
  assert.equal(await useRoleStore.getState().saveRole(), true);
  assert.equal(Object.hasOwn(submitted, "role_id"), false);
  assert.equal(useRoleStore.getState().currentRole.role_id, serverId);
  assert.equal(useRoleStore.getState().loadedRoleId, serverId);
});

test("import invalidates overwritten details without changing the current chat selection", async () => {
  resetStore();
  roleApi.fetchList = async () => [...details.values()];
  roleApi.fetchDetail = async id => details.get(id);
  await useRoleStore.getState().loadRoles(101);
  invalidateImportedRole(101);
  roleApi.fetchDetail = async id => ({ ...details.get(id), role_name: "更新后的甲" });
  roleApi.fetchList = async () => [...details.values()].map(role => role.role_id === 101 ? { ...role, role_name: "更新后的甲" } : role);
  await useRoleStore.getState().loadRoles(101);
  assert.equal(useRoleStore.getState().currentRole.role_name, "更新后的甲");
  assert.equal(getRuntimeConfig().roleId, 101);
  assert.equal(getRuntimeConfig().roleName, "更新后的甲");
  invalidateImportedRole(999999999999999);
  assert.equal(useRoleStore.getState().currentRole.role_id, 101);
  assert.equal(getRuntimeConfig().roleId, 101);
  assert.equal(getRuntimeConfig().roleName, "更新后的甲");
});

test("a list started before import cannot hide the newly imported role when it arrives late", async () => {
  resetStore();
  let finishOld;
  roleApi.fetchList = () => new Promise(resolve => { finishOld = resolve; });
  roleApi.fetchDetail = async id => details.get(id);
  const oldRead = useRoleStore.getState().loadRoles(101);
  const imported = { role_id: 999999999999999, role_name: "导入角色" };
  invalidateImportedRole(imported.role_id);
  roleApi.fetchList = async () => [...details.values(), imported];
  await useRoleStore.getState().loadRoles(101);
  finishOld([...details.values()]);
  await oldRead;
  assert.ok(useRoleStore.getState().roles.some(role => role.role_id === imported.role_id));
  assert.equal(getRuntimeConfig().roleId, 101);
});

test("queued role activations leave local and remote selection on the last choice", async () => {
  resetStore();
  const remoteSelections = [];
  roleApi.fetchDetail = async (roleId) => details.get(roleId);
  api.saveLocalConfig = async ({ role_id }) => {
    remoteSelections.push(role_id);
    return {};
  };

  await Promise.all([
    useRoleStore.getState().activateRole(102, "http://localhost:9876"),
    useRoleStore.getState().activateRole(103, "http://localhost:9876"),
  ]);

  assert.deepEqual(remoteSelections, [102, 103]);
  assert.equal(getRuntimeConfig().roleId, 103);
  assert.equal(useRoleStore.getState().currentRole.role_id, 103);
});

test("switching to a role without a nickname clears the previous role's nickname", async () => {
  resetStore();
  roleApi.fetchDetail = async id => id === 102 ? { ...details.get(id), companion_name: "" } : details.get(id);
  api.saveLocalConfig = async () => ({});
  await useRoleStore.getState().activateRole(101, "http://localhost:9876");
  assert.equal(getRuntimeConfig().companionName, "我");
  await useRoleStore.getState().activateRole(102, "http://localhost:9876");
  assert.equal(getRuntimeConfig().companionName, "");
});

test("deleting a non-current role preserves the active role", async () => {
  resetStore();
  let configWrites = 0;
  roleApi.delete = async () => null;
  api.saveLocalConfig = async () => { configWrites += 1; return {}; };

  await useRoleStore.getState().deleteRole(102, "http://localhost:9876");

  assert.equal(configWrites, 0);
  assert.equal(getRuntimeConfig().roleId, 101);
  assert.equal(useRoleStore.getState().currentRole.role_id, 101);
});

test("deleting the current role activates a valid remaining role", async () => {
  resetStore();
  const configWrites = [];
  roleApi.delete = async () => null;
  roleApi.fetchDetail = async (roleId) => details.get(roleId);
  api.saveLocalConfig = async ({ role_id }) => { configWrites.push(role_id); return {}; };

  await useRoleStore.getState().deleteRole(101, "http://localhost:9876");

  assert.deepEqual(configWrites, [102]);
  assert.equal(getRuntimeConfig().roleId, 102);
  assert.equal(useRoleStore.getState().currentRole.role_id, 102);
});

test("deleting the last role clears the current selection and loaded details", async () => {
  resetStore();
  persistRuntimeConfig({ companionName: "旧角色称呼" });
  useRoleStore.setState({ roles: [details.get(101)], relationshipSummary: "旧角色关系" });
  const deleted = [];
  roleApi.delete = async (roleId) => { deleted.push(roleId); };
  api.saveLocalConfig = async () => { throw new Error("empty selection is cleared by deletion"); };

  await useRoleStore.getState().deleteRole(101, "http://localhost:9876");

  assert.deepEqual(deleted, [101]);
  assert.equal(getRuntimeConfig().roleId, 0);
  assert.equal(storage.getItem("role_name"), null);
  assert.equal(storage.getItem("companion_name"), null);
  assert.equal(getRuntimeConfig().companionName, "");
  const state = useRoleStore.getState();
  assert.deepEqual(state.roles, []);
  for (const key of ["currentRole", "loadedSnapshot", "selectedRoleId", "loadedRoleId", "requestedRoleId", "relationshipState"]) {
    assert.equal(state[key], null, key);
  }
  assert.equal(state.relationshipSummary, "");
  assert.equal(state.notice, "角色已删除");
});

test("a remote empty roster clears the active role and ignores late reads and writes", async () => {
  resetStore();
  const role = details.get(101);
  useRoleStore.setState({ roles: [role], relationshipSummary: "已删除角色的关系" });
  let finishDetail, finishSave;
  roleApi.fetchDetail = () => new Promise(resolve => { finishDetail = resolve; });
  roleApi.save = () => new Promise(resolve => { finishSave = resolve; });
  const detail = useRoleStore.getState().loadRole(101, { fresh: true });
  const save = useRoleStore.getState().saveRole();
  roleApi.fetchList = async () => [];
  await useRoleStore.getState().loadRoles();
  finishDetail(role);
  finishSave(role);

  assert.equal(await detail, false);
  assert.equal(await save, false);
  assert.deepEqual(useRoleStore.getState().roles, []);
  assert.equal(useRoleStore.getState().currentRole, null);
  assert.equal(useRoleStore.getState().requestedRoleId, null);
  assert.equal(useRoleStore.getState().relationshipSummary, "");
  assert.equal(useRoleStore.getState().error, null);
  assert.equal(getRuntimeConfig().roleId, 0);
});

test("a roster read started before a confirmed deletion cannot restore the deleted card", async () => {
  resetStore();
  const role = details.get(101);
  useRoleStore.setState({ roles: [role] });
  let finishList;
  roleApi.fetchList = () => new Promise(resolve => { finishList = resolve; });
  roleApi.delete = async () => null;
  const pending = useRoleStore.getState().loadRoles();
  assert.equal(await useRoleStore.getState().deleteRole(101), true);
  finishList([role]);
  await pending;

  assert.deepEqual(useRoleStore.getState().roles, []);
  assert.equal(useRoleStore.getState().currentRole, null);
  assert.equal(getRuntimeConfig().roleId, 0);
});

test("a remote config failure after deletion keeps the local fallback role valid", async () => {
  resetStore();
  roleApi.delete = async () => null;
  roleApi.fetchDetail = async (roleId) => details.get(roleId);
  api.saveLocalConfig = async () => { throw new Error("remote unavailable"); };

  await useRoleStore.getState().deleteRole(101, "http://localhost:9876");

  assert.equal(getRuntimeConfig().roleId, 102);
  assert.equal(useRoleStore.getState().currentRole.role_id, 102);
  assert.match(useRoleStore.getState().notice, /已删除.*后台同步失败/);
});

test("committed deletion with residual files clears the last role and preserves the cleanup warning", async () => {
  resetStore();
  useRoleStore.setState({ roles: [details.get(101)] });
  roleApi.delete = async () => { throw new ApiError({
    errorCode: "SYS-2013", httpStatus: 500, userMessage: "角色已删除，部分旧资源清理失败",
  }); };
  await useRoleStore.getState().deleteRole(101);
  assert.deepEqual(useRoleStore.getState().roles, []);
  assert.equal(getRuntimeConfig().roleId, 0);
  assert.equal(useRoleStore.getState().notice, "");
  assert.match(useRoleStore.getState().error.message, /角色已删除.*清理失败/);
});

test("uncommitted deletion errors retain the role and remain retryable", async () => {
  resetStore();
  roleApi.delete = async () => { throw new ApiError({
    errorCode: "COMMON-9004", httpStatus: 503, userMessage: "连接中断",
  }); };
  await assert.rejects(useRoleStore.getState().deleteRole(101));
  assert.equal(useRoleStore.getState().roles.length, 3);
  assert.equal(getRuntimeConfig().roleId, 101);
});

test("deleting roles in any order keeps the selection inside the surviving roster", async () => {
  const ids = [...details.keys()];
  for (const active of ids) {
    for (const first of ids) {
      for (const second of ids.filter(id => id !== first)) {
        resetStore(active);
        const surviving = new Set(ids);
        const order = [first, second, ids.find(id => id !== first && id !== second)];
        roleApi.delete = async id => { assert.ok(surviving.delete(id)); };
        roleApi.fetchList = async () => [...surviving].map(id => details.get(id));
        roleApi.fetchDetail = async id => details.get(id);
        api.saveLocalConfig = async () => ({});
        for (const id of order) {
          const previous = getRuntimeConfig().roleId;
          await useRoleStore.getState().deleteRole(id, "http://localhost:9876");
          const state = useRoleStore.getState();
          assert.deepEqual(new Set(state.roles.map(role => role.role_id)), surviving);
          if (surviving.size === 0) {
            assert.equal(getRuntimeConfig().roleId, 0);
            assert.equal(state.currentRole, null);
            assert.equal(state.loadedSnapshot, null);
          } else {
            const selected = getRuntimeConfig().roleId;
            assert.ok(surviving.has(selected));
            assert.equal(state.currentRole.role_id, selected);
            if (surviving.has(previous)) assert.equal(selected, previous);
          }
        }
      }
    }
  }
});

test("refreshing a large roster reads prior role identifiers a linear number of times", async () => {
  resetStore();
  let previousIdReads = 0;
  const list = Array.from({ length: 256 }, (_, index) => ({
    role_id: 101 + index, role_name: String(index), archived_at: null,
  }));
  const previous = list.map(role => ({
    ...role,
    get role_id() {
      previousIdReads++;
      return role.role_id;
    },
  }));
  useRoleStore.setState({ roles: previous, currentRole: list[0] });
  roleApi.fetchList = async () => list;
  await useRoleStore.getState().loadRoles(101);
  assert.equal(useRoleStore.getState().error, null);
  assert.deepEqual(useRoleStore.getState().roles, list);
  assert.equal(useRoleStore.getState().currentRole.role_id, 101);
  assert.ok(previousIdReads < 10 * list.length, `old identifiers read ${previousIdReads} times`);
});
