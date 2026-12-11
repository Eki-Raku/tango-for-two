import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readApiSource } from "../../helpers/apiSourceForTests.mjs";
import { readSourceFamily } from "../../helpers/readSourceFamily.mjs";



const roleEditSource = readSourceFamily(new URL("../../../app/pages/Capabilities/Capabilities.tsx", import.meta.url), "utf8");
const panelSource = readSourceFamily(new URL("../../../app/components/role/ProactivePreferencesPanel.tsx", import.meta.url), "utf8");
const notificationSource = readSourceFamily(new URL("../../../app/components/role/AccountNotificationControls.tsx", import.meta.url), "utf8");
const accountPageSource = readSourceFamily(new URL("../../../app/features/settings/NotificationSettingsSection.tsx", import.meta.url), "utf8");
const apiSource = readApiSource();


test("capabilities mounts a focused proactive preferences panel", () => {
  assert.match(roleEditSource, /ProactivePreferencesPanel/);
  assert.match(roleEditSource, /roleId=\{routeRoleId\}/);
  assert.match(roleEditSource, /backendPath=\{runtime\.backendPath\}/);
  assert.match(panelSource, /主动联系/);
  assert.match(panelSource, /联系频率/);
  assert.match(panelSource, /免打扰时段/);
  assert.doesNotMatch(panelSource, /<AccountNotificationControls|<AccountProactiveControls/);
  assert.match(accountPageSource, /<AccountNotificationControls/);
  assert.match(accountPageSource, /<AccountProactiveControls/);
  assert.match(notificationSource, /锁屏通知隐私/);
  assert.doesNotMatch(notificationSource, /远坂凛|下班后记得/);
  assert.match(panelSource, /保存相处偏好/);
  assert.match(notificationSource, /保存通知设置/);
});


test("panel uses shared controls and explicit save", () => {
  assert.match(panelSource, /T2Checkbox/);
  assert.match(panelSource, /<fieldset/);
  assert.match(panelSource, /type="radio"/);
  assert.match(notificationSource, /const selected = preferences\.push_preview_level === option\.value/);
  assert.match(notificationSource, /checked=\{selected\}/);
  assert.match(notificationSource, /onChange=\{\(\) => update\("push_preview_level", option\.value\)\}/);
  assert.match(notificationSource, /notification-preview-card/);
  assert.match(notificationSource, /notification-lockscreen-mock/);
  assert.match(panelSource, /T2Input/);
  assert.match(panelSource, /type="time"/);
  assert.match(panelSource, /T2Button/);
  assert.match(panelSource, /proactiveApi\.updatePreferences/);
  assert.doesNotMatch(panelSource, /publishNotificationPrivacy|push_preview_level|desktop_online_suppresses_mobile/);
  assert.match(notificationSource, /request\(local \? "\/notifications\/privacy" : "\/system\/settings", \{\s*method: local \? "PATCH" : "POST", backendPath, body: patch,/);
  assert.match(notificationSource, /publishNotificationPrivacy/);
  assert.match(notificationSource, /getNativeNotificationPermission/);
  assert.match(notificationSource, /requestNativeNotificationPermission/);
  for (const source of [panelSource, notificationSource]) {
    assert.doesNotMatch(source, /getBrowserWebPushStatus|enableBrowserWebPush|disableBrowserWebPush/);
    assert.doesNotMatch(source, /开启浏览器通知|撤销浏览器通知|浏览器已拒绝通知权限/);
    assert.doesNotMatch(source, /<select[\s>]|type="checkbox"/);
  }
  assert.match(notificationSource, /系统通知权限/);
  assert.match(notificationSource, /授权通知/);
  assert.match(notificationSource, /if \(nativeNotificationPermission === "prompt"\) void requestNotificationPermission\(\)/);
  assert.match(notificationSource, /getNativeNotificationPermission\(\)\.then\(setNativeNotificationPermission\)/);
  assert.match(notificationSource, /重试/);
  assert.doesNotMatch(notificationSource, /useEffect\([\s\S]{0,300}requestNativeNotificationPermission/);
});


test("proactive preferences API exposes the compatible GET and role-only PUT contracts", () => {
  assert.match(apiSource, /export type ProactivePreferences/);
  assert.match(apiSource, /export const proactiveApi/);
  assert.match(apiSource, /fetchPreferences\(roleId: number/);
  assert.match(apiSource, /\/proactive\/preferences\?role_id=/);
  assert.match(apiSource, /updatePreferences\(preferences: RoleProactivePreferences/);
  assert.match(apiSource, /method: "PUT"/);
});
