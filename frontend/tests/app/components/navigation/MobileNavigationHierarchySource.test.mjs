import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readAppCssSource } from "../../../helpers/appCssSourceForTests.mjs";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const layoutUrl = new URL("../../../../app/components/layout/MainLayout.tsx", import.meta.url);
const roleEditUrl = new URL("../../../../app/pages/RoleEdit/RoleEdit.tsx", import.meta.url);
const scheduleUrl = new URL("../../../../app/pages/TodaySchedule/TodaySchedule.tsx", import.meta.url);
const workshopShellUrl = new URL("../../../../app/features/role-workshop/WorkshopShell.tsx", import.meta.url);
const chatUrl = new URL("../../../../app/pages/Chat/Chat.tsx", import.meta.url);
const rolesUrl = new URL("../../../../app/pages/Roles/Roles.tsx", import.meta.url);

const [layoutSource, appCssSource, roleEditSource, scheduleSource, workshopShellSource, chatSource, rolesSource] = await Promise.all([
  readFile(layoutUrl, "utf8"),
  Promise.resolve(readAppCssSource()),
  Promise.resolve(readSourceFamily(roleEditUrl)),
  readFile(scheduleUrl, "utf8"),
  readFile(workshopShellUrl, "utf8"),
  Promise.resolve(readSourceFamily(chatUrl)),
  readFile(rolesUrl, "utf8"),
]);

test("primary mobile destinations share the navigation clearance without a fabricated back button", () => {
  assert.doesNotMatch(layoutSource, /MobileBackButton/);
  assert.doesNotMatch(appCssSource, /\.mobile-back-button\s*\{/);
  assert.match(layoutSource, /companion-main/);
  assert.match(appCssSource, /padding:\s*var\(--app-top-clearance\)/);
});

test("detail pages keep their return action in the page context", () => {
  assert.match(roleEditSource, /className="role-profile-back"[\s\S]*角色卡片/);
  assert.match(roleEditSource, /navigate\("\/roles", \{ replace: true \}\)/);
  assert.match(roleEditSource, /role-profile-index/);
  assert.match(roleEditSource, /aria-label="角色资料分区"/);
  assert.doesNotMatch(scheduleSource, /返回联络/);
});

test("workshop carries the source page into its own exit action", () => {
  assert.match(workshopShellSource, /resolveWorkshopExitTarget/);
  assert.match(workshopShellSource, /allowedExit = \[resolveWorkshopExitTarget\(location\.state\)/);
  assert.match(workshopShellSource, /!accessRef\.current\.canVisit\(allowedExit\)/);
  assert.match(workshopShellSource, /navigate\(allowedExit, \{ replace: true \}\)/);
  assert.match(chatSource, /returnTo:\s*"\/chat"/);
  assert.match(rolesSource, /returnTo:\s*"\/roles"/);
});
