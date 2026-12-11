import assert from "node:assert/strict";
import { readSourceFamily } from "../../helpers/readSourceFamily.mjs";
import test from "node:test";

const rolesPageSource = readSourceFamily(new URL("../../../app/pages/Roles/Roles.tsx", import.meta.url), "utf8");
const roleStoreSource = readSourceFamily(new URL("../../../app/stores/roleStore.ts", import.meta.url), "utf8");

test("role deletion is available without entering edit mode", () => {
  // 删除入口在角色卡背面（翻牌 UI），点击触发二次确认弹窗 handleRequestDelete，
  // 再由 ThemedDialog 确认后调用 store.deleteRole —— 无需进入编辑模式。
  assert.match(
    rolesPageSource,
    /onClick=\{\(\)\s*=>\s*handleRequestDelete\(role\.role_id,\s*role\.role_name\)\}/,
    "delete button should be rendered on the role card",
  );
  assert.match(
    rolesPageSource,
    /<RoleDeleteDialog[\s\S]*onDelete=\{async proof =>/,
    "role card must route deletion through the timed dialog",
  );
  assert.match(
    roleStoreSource,
    /deleteRole: async \(roleId\?, backendPath\?, proof\?, sessionId\?\) => \{/,
    "store should expose deleteRole",
  );
});

test("role deletion only switches when the active role was deleted", () => {
  assert.doesNotMatch(roleStoreSource, /roleId:\s*0,\s*roleName:\s*"未选择角色"/);
  assert.match(roleStoreSource, /deleteRole:\s*async\s*\(roleId\?, backendPath\?, proof\?, sessionId\?\)/);
  assert.match(roleStoreSource, /const activeRoleId = getRuntimeConfig\(\)\.roleId/);
  assert.match(roleStoreSource, /if \(targetRoleId === activeRoleId\) \{[\s\S]*await get\(\)\.activateRole\(nextRole\.role_id, backendPath\)/);
});

test("role selection persists current role to backend local config", () => {
  assert.match(roleStoreSource, /activateRole: async \(roleId, backendPath\) => \{/);
  assert.match(roleStoreSource, /api\.saveLocalConfig\(\{ role_id: roleId \}, backendPath\)/);
  assert.match(rolesPageSource, /activateRole\(role\.role_id, runtime\.backendPath\)/);
  assert.doesNotMatch(rolesPageSource, /api\.saveLocalConfig/);
});
