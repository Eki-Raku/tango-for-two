import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readApiSource } from "../../../helpers/apiSourceForTests.mjs";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";


const profileSource = readSourceFamily(new URL("../../../../app/pages/Profile/Profile.tsx", import.meta.url), "utf8");
const apiSource = readApiSource();
const authStoreSource = readSourceFamily(new URL("../../../../app/stores/authStore.ts", import.meta.url), "utf8");

test("profile exposes redacted active sessions, single revoke and confirmed all-session logout", () => {
  assert.match(apiSource, /sessions\(\)/);
  assert.match(apiSource, /revokeSession/);
  assert.match(apiSource, /scope:\s*"current"\s*\|\s*"all"/);
  assert.match(profileSource, /登录会话/);
  assert.match(profileSource, /当前会话/);
  assert.match(profileSource, /authApi\.sessions\(\)/);
  assert.match(profileSource, /authApi\.revokeSession/);
  assert.match(profileSource, /ThemedDialog/);
  assert.match(profileSource, /退出全部/);
  assert.match(profileSource, /退出登录/);
  assert.match(profileSource, /handleLogout\("current"\)/);
  assert.match(profileSource, /handleLogout\("all"\)/);
  assert.doesNotMatch(profileSource, /退出当前会话/);
  assert.doesNotMatch(profileSource, /device_id/);
  assert.match(authStoreSource, /logout:\s*async\s*\(scope\s*=\s*"current"\)/);
  assert.doesNotMatch(authStoreSource, /device_id:\s*deviceId/);
});

 test("other-session logout is atomic and current session is protected", () => {
  assert.match(apiSource, /revokeOtherSessions\(\)/);
  assert.match(apiSource, /\/auth\/sessions\/revoke-others/);
  assert.match(profileSource, /authApi\.revokeOtherSessions\(\)/);
  assert.match(profileSource, /items\.filter\(item => item\.current\)/);
  assert.match(profileSource, /othersConfirm/);
  assert.match(profileSource, /onRevokeOthers/);
 });
