import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const rolesSource = readSourceFamily(new URL("../../../../app/pages/Roles/Roles.tsx", import.meta.url), "utf8");
const roleEditSource = readSourceFamily(new URL("../../../../app/pages/RoleEdit/RoleEdit.tsx", import.meta.url), "utf8");
const roleStoreSource = readSourceFamily(new URL("../../../../app/stores/roleStore.ts", import.meta.url), "utf8");

test("roles page renders every role with one compact current-role signal", () => {
  assert.doesNotMatch(rolesSource, /NativeSelect/);
  assert.match(rolesSource, /const sortedRoles = useMemo\(/);
  assert.doesNotMatch(rolesSource, /slice\(0,\s*4\)/);
  assert.match(rolesSource, /sortedRoles\.map\(\(role\)/);
  assert.match(rolesSource, />当前</);
  assert.match(rolesSource, /设为当前/);
  assert.doesNotMatch(rolesSource, /当前接入角色/);
  assert.doesNotMatch(rolesSource, /所有渠道将默认进入此角色/);
  assert.doesNotMatch(rolesSource, /activeRolePanel/);
  assert.doesNotMatch(rolesSource, /ring-2 ring-primary\/55/);
});

test("current role changes only through the store activation action", () => {
  assert.match(rolesSource, /activateRole\(role\.role_id, runtime\.backendPath\)/);
  assert.match(roleStoreSource, /activateRole: async \(roleId, backendPath\) => \{/);
  assert.match(roleStoreSource, /await get\(\)\.loadRole\(roleId\)/);
  assert.match(roleStoreSource, /api\.saveLocalConfig\(\{ role_id: roleId \}, backendPath\)/);
  assert.doesNotMatch(rolesSource, /persistedBackendRoleIdRef/);
  assert.doesNotMatch(rolesSource, /api\.saveLocalConfig/);
});

test("editing and deleting a non-current role do not activate it", () => {
  assert.match(rolesSource, /navigate\(`\/roles\/\$\{role\.role_id\}\/edit`\)/);
  assert.doesNotMatch(roleEditSource, /patch\.roleId\s*=\s*currentRole\.role_id/);
  assert.match(roleStoreSource, /if \(targetRoleId === activeRoleId\)/);
  assert.match(roleStoreSource, /await get\(\)\.activateRole\(nextRole\.role_id, backendPath\)/);
});
