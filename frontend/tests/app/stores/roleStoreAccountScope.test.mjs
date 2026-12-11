import assert from "node:assert/strict";
import test from "node:test";

class MemoryStorage {
  values = new Map();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
  key(index) { return [...this.values.keys()][index] ?? null; }
}

const TEST_BACKEND = "https://api.game.example";
const storage = new MemoryStorage();
globalThis.localStorage = storage;
globalThis.window = new EventTarget();
Object.assign(globalThis.window, {
  localStorage: storage,
  location: { protocol: "https:", hostname: "app.game.example" },
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
});
globalThis.document = {
  cookie: "",
  documentElement: {
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    dataset: {},
    style: { setProperty() {} },
  },
};
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    language: "zh-CN",
    languages: ["zh-CN"],
    platform: "macOS",
    userAgent: "role scope test",
  },
});
globalThis.fetch = async (url) => {
  if (String(url).endsWith("/t2-config.json")) {
    return new Response(JSON.stringify({ backendPath: TEST_BACKEND }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  return new Response("{}", { status: 404 });
};

const { roleApi } = await import("../../../app/lib/api.ts");
const { loadRuntimeConfig, persistRuntimeConfig, getRuntimeConfig } = await import("../../../app/lib/runtime-config.ts");
const { setStoredAuthTokens } = await import("../../../app/lib/auth-tokens.ts");
const { useAuthStore } = await import("../../../app/stores/authStore.ts");
const { useRoleStore } = await import("../../../app/stores/roleStore.ts");
await loadRuntimeConfig();

const originalFetchList = roleApi.fetchList;
const originalFetchDetail = roleApi.fetchDetail;
let sessionSequence = 0;

function role(roleId, name) {
  return {
    role_id: roleId,
    profile_revision: 1,
    role_name: name,
    companion_name: "我",
    event_deltas: [],
  };
}

function authenticate(accountId, sessionId) {
  setStoredAuthTokens({
    accessToken: `access-${sessionId}`,
    refreshToken: `refresh-${sessionId}`,
    sessionId,
  });
  useAuthStore.setState({
    user: { user_id: accountId, user_name: accountId },
    accessToken: `access-${sessionId}`,
    refreshToken: `refresh-${sessionId}`,
    isAuthenticated: true,
    hydrated: true,
    status: "authenticated",
    error: null,
  });
}

function resetRoleState() {
  useRoleStore.setState({
    roles: [],
    currentRole: null,
    loadedSnapshot: null,
    selectedRoleId: null,
    loadedRoleId: null,
    requestedRoleId: null,
    loadedRoleList: false,
    relationshipState: null,
    relationshipSummary: "",
    loading: false,
    refreshing: false,
    saving: false,
    isEditing: false,
    error: null,
    notice: "",
  });
}

test.beforeEach(() => {
  sessionSequence += 1;
  storage.clear();
  authenticate("account-a", `session-a-${sessionSequence}`);
  resetRoleState();
});

test.afterEach(() => {
  roleApi.fetchList = originalFetchList;
  roleApi.fetchDetail = originalFetchDetail;
});

test.after(() => {
  delete globalThis.fetch;
  delete globalThis.document;
  delete globalThis.window;
  delete globalThis.localStorage;
  delete globalThis.navigator;
});

test("an old account role-list response cannot repopulate state after a session boundary", async () => {
  let resolveAccountA;
  roleApi.fetchList = () => new Promise((resolve) => { resolveAccountA = resolve; });
  roleApi.fetchDetail = async (roleId) => role(roleId, "账号 A 角色");

  const pendingAccountA = useRoleStore.getState().loadRoles();
  authenticate("account-b", `session-b-${sessionSequence}`);
  resolveAccountA([role(7, "账号 A 角色")]);
  await pendingAccountA;

  assert.deepEqual(useRoleStore.getState().roles, []);
  assert.equal(useRoleStore.getState().currentRole, null);

  roleApi.fetchList = async () => [role(7, "账号 B 角色")];
  roleApi.fetchDetail = async () => role(7, "账号 B 角色");
  await useRoleStore.getState().loadRoles();

  assert.equal(useRoleStore.getState().roles[0]?.role_name, "账号 B 角色");
  assert.equal(useRoleStore.getState().currentRole?.role_name, "账号 B 角色");
});

test("same role id is fetched again instead of reusing another session detail", async () => {
  roleApi.fetchDetail = async () => role(7, "会话 A 详情");
  await useRoleStore.getState().loadRole(7);
  assert.equal(useRoleStore.getState().currentRole?.role_name, "会话 A 详情");

  authenticate("account-a", `session-new-${sessionSequence}`);
  roleApi.fetchDetail = async () => role(7, "会话 B 详情");
  await useRoleStore.getState().loadRole(7);

  assert.equal(useRoleStore.getState().currentRole?.role_name, "会话 B 详情");
});

test("archive refresh clears chat selection, keeps explicit detail readable, and reunion discards the archived cache", async () => {
  let archivedAt = null;
  let detailReads = 0;
  roleApi.fetchList = async () => [{ ...role(7, "合成角色"), archived_at: archivedAt }];
  roleApi.fetchDetail = async () => { detailReads++; return { ...role(7, "合成角色"), archived_at: archivedAt }; };
  await useRoleStore.getState().loadRoles(7);
  persistRuntimeConfig({ roleId: 7 });
  archivedAt = "2026-10-28T00:00:00Z";
  await useRoleStore.getState().loadRoles(7);
  assert.equal(getRuntimeConfig().roleId, 0);
  assert.equal(useRoleStore.getState().currentRole.archived_at, archivedAt);
  await assert.rejects(useRoleStore.getState().activateRole(7), /不可联络/);
  assert.equal(getRuntimeConfig().roleId, 0);
  archivedAt = null;
  await useRoleStore.getState().loadRoles(7);
  assert.equal(useRoleStore.getState().currentRole.archived_at, null);
  assert.equal(detailReads, 3);
  assert.equal(getRuntimeConfig().roleId, 0, "reunion does not silently switch the conversation");
});

test("an archived-only role list does not automatically load a chat role", async () => {
  roleApi.fetchList = async () => [{ ...role(7, "已暂停"), archived_at: "2026-10-28T00:00:00Z" }];
  roleApi.fetchDetail = async () => assert.fail("archived role must require an explicit read");
  await useRoleStore.getState().loadRoles();
  assert.equal(useRoleStore.getState().currentRole, null);
  assert.equal(useRoleStore.getState().roles.length, 1);
});

test("access-token rotation inside the same session preserves role state", () => {
  const sessionId = `session-a-${sessionSequence}`;
  useRoleStore.setState({ roles: [role(7, "仍在当前会话")] });

  setStoredAuthTokens({
    accessToken: "rotated-access",
    refreshToken: "rotated-refresh",
    sessionId,
  });

  assert.equal(useRoleStore.getState().roles[0]?.role_name, "仍在当前会话");
});

test("returning to an in-flight role selects its response instead of the intervening role", async () => {
  const finishes = new Map();
  let reads = 0;
  roleApi.fetchDetail = id => {
    reads += 1;
    return new Promise(resolve => finishes.set(id, resolve));
  };
  const firstA = useRoleStore.getState().loadRole(101);
  const pendingB = useRoleStore.getState().loadRole(102);
  const returnA = useRoleStore.getState().loadRole(101);
  assert.equal(reads, 2, "返回 A 复用同一在途读取");
  assert.equal(useRoleStore.getState().requestedRoleId, 101);
  finishes.get(102)(role(102, "角色 B"));
  await pendingB;
  assert.equal(useRoleStore.getState().currentRole, null, "B 不能占据已返回 A 的页面");
  finishes.get(101)(role(101, "角色 A"));
  await Promise.all([firstA, returnA]);
  assert.equal(useRoleStore.getState().currentRole.role_id, 101);
  assert.equal(useRoleStore.getState().loadedRoleId, 101);
});

test("creation sends the chosen mode, subsequent profile saves omit it", async () => {
  const originalSave = roleApi.save;
  const payloads = [];
  roleApi.save = async payload => {
    payloads.push(payload);
    return { ...useRoleStore.getState().currentRole, ...payload,
      role_id: payload.role_id ?? 101, profile_revision: payloads.length,
      role_name: payload.role_name.trim() };
  };
  try {
    useRoleStore.getState().createRole();
    useRoleStore.getState().updateCurrentRole({ role_name: "合成角色", interaction_mode: "scene" });
    assert.equal(await useRoleStore.getState().saveRole(), true);
    assert.equal(payloads[0].interaction_mode, "scene");
    useRoleStore.getState().updateCurrentRole({ companion_name: "朋友" });
    assert.equal(await useRoleStore.getState().saveRole(), true);
    assert.equal(Object.hasOwn(payloads[1], "interaction_mode"), false);
    assert.equal(payloads[1].profile_revision, 1);
    assert.equal(payloads[1].companion_name, "朋友");
    assert.equal(useRoleStore.getState().currentRole.interaction_mode, "scene");
  } finally { roleApi.save = originalSave; }
});

test("a fresh edit read bypasses cached data and saves the normalized response at the next revision", async () => {
  const originalSave = roleApi.save;
  await useRoleStore.getState().loadRole(101);
  roleApi.fetchDetail = async () => ({ ...role(101, "已更新"), profile_revision: 3 });
  assert.equal(await useRoleStore.getState().loadRole(101, { fresh: true }), true);
  useRoleStore.getState().updateCurrentRole({ role_name: "  玩家编辑  " });
  roleApi.save = async payload => {
    assert.equal(payload.profile_revision, 3);
    return { ...role(101, "玩家编辑"), profile_revision: 4 };
  };
  try {
    assert.equal(await useRoleStore.getState().saveRole(), true);
    assert.equal(useRoleStore.getState().currentRole.role_name, "玩家编辑");
    assert.equal(useRoleStore.getState().loadedSnapshot.profile_revision, 4);
  } finally { roleApi.save = originalSave; }
});

// 保存只验证 store 边界；全部 API 为内存替身。
for (const fail of [false, true]) {
  test(`late role save ${fail ? "failure" : "success"} preserves the newly selected role`, async () => {
    const originalSave = roleApi.save;
    let finish;
    roleApi.fetchDetail = async id => role(id, `角色 ${id}`);
    await useRoleStore.getState().loadRole(101);
    roleApi.save = () => new Promise((resolve, reject) => { finish = fail ? reject : resolve; });
    try {
      const pending = useRoleStore.getState().saveRole();
      await useRoleStore.getState().loadRole(102);
      finish(fail ? new Error("模拟保存失败") : { role_id: 101 });
      await pending;
      assert.equal(useRoleStore.getState().currentRole.role_id, 102);
      assert.equal(useRoleStore.getState().notice, "");
      assert.equal(useRoleStore.getState().error, null);
      assert.equal(useRoleStore.getState().saving, false);
    } finally { roleApi.save = originalSave; }
  });
}

test("role save cannot reclaim a cached view after A → B → A", async () => {
  const originalSave = roleApi.save;
  let finish;
  roleApi.fetchDetail = async id => role(id, `角色 ${id}`);
  await useRoleStore.getState().loadRole(101);
  roleApi.save = () => new Promise(resolve => { finish = resolve; });
  try {
    const pending = useRoleStore.getState().saveRole();
    await useRoleStore.getState().loadRole(102);
    await useRoleStore.getState().loadRole(101);
    useRoleStore.getState().updateCurrentRole({ role_name: "新视图中的编辑" });
    finish({ role_id: 101 });
    await pending;
    assert.equal(useRoleStore.getState().currentRole.role_name, "新视图中的编辑");
    assert.equal(useRoleStore.getState().notice, "");
    assert.equal(useRoleStore.getState().saving, false);
  } finally { roleApi.save = originalSave; }
});

test("a late committed save invalidates its old role cache without changing the current view", async () => {
  const originalSave = roleApi.save;
  let finish;
  let committedName = "旧的角色名称";
  roleApi.fetchDetail = async id => role(id, id === 101 ? committedName : "角色 B");
  await useRoleStore.getState().loadRole(101);
  useRoleStore.getState().updateCurrentRole({ role_name: "已提交的新名称" });
  roleApi.save = () => new Promise(resolve => { finish = resolve; });
  try {
    const pending = useRoleStore.getState().saveRole();
    await useRoleStore.getState().loadRole(102);
    committedName = "已提交的新名称";
    finish({ role_id: 101 });
    await pending;
    assert.equal(useRoleStore.getState().currentRole.role_id, 102);
    await useRoleStore.getState().loadRole(101);
    assert.equal(useRoleStore.getState().currentRole.role_name, committedName);
  } finally { roleApi.save = originalSave; }
});

test("a new role can save while an old view request is pending and owns its own busy state", async () => {
  const originalSave = roleApi.save;
  const finishes = new Map();
  roleApi.fetchDetail = async id => role(id, `角色 ${id}`);
  roleApi.fetchList = async () => [role(101, "角色 A"), role(102, "角色 B")];
  await useRoleStore.getState().loadRole(101);
  roleApi.save = payload => new Promise(resolve => finishes.set(payload.role_id, resolve));
  try {
    const oldSave = useRoleStore.getState().saveRole();
    await useRoleStore.getState().loadRole(102);
    assert.equal(useRoleStore.getState().saving, false, "旧视图的请求不占住新角色操作");
    const newSave = useRoleStore.getState().saveRole();
    assert.equal(useRoleStore.getState().saving, true);
    finishes.get(101)({ role_id: 101 });
    await oldSave;
    assert.equal(useRoleStore.getState().currentRole.role_id, 102);
    assert.equal(useRoleStore.getState().saving, true, "旧请求不得解除新请求的busy");
    finishes.get(102)({ role_id: 102 });
    assert.equal(await newSave, true);
    assert.equal(useRoleStore.getState().saving, false);
  } finally { roleApi.save = originalSave; }
});

test("a skipped save returns no success even when an earlier notice remains", async () => {
  useRoleStore.setState({ notice: "角色已保存", saving: true });
  assert.equal(await useRoleStore.getState().saveRole(), false);
});
