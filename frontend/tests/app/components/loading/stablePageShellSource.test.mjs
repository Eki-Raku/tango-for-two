import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const pageShellSource = readSourceFamily(
  new URL("../../../../app/components/loading/PageShell.tsx", import.meta.url),
  "utf8",
);
const rolesSource = readSourceFamily(
  new URL("../../../../app/pages/Roles/Roles.tsx", import.meta.url),
  "utf8",
);
const settingsSource = readSourceFamily(
  new URL("../../../../app/pages/Settings/Settings.tsx", import.meta.url),
  "utf8",
);
const unsavedProviderSource = readSourceFamily(
  new URL("../../../../app/components/transition/UnsavedChangesProvider.tsx", import.meta.url),
  "utf8",
);
const settingsNavigationSource = readSourceFamily(
  new URL("../../../../app/pages/Settings/settingsNavigation.ts", import.meta.url),
  "utf8",
);

test("PageShell is a data-slot placeholder and never creates a second page frame", () => {
  assert.doesNotMatch(pageShellSource, /pageshell-frame/);
  assert.doesNotMatch(pageShellSource, /pageshell-title/);
  assert.doesNotMatch(pageShellSource, /loading \? "opacity-0"/);
  assert.match(pageShellSource, /aria-busy=\{loading\}/);
  assert.match(pageShellSource, /loading \? \(skeleton \?\? <VariantOutline/);
});

test("roles keep their toolbar while only the card gallery is loading", () => {
  assert.doesNotMatch(rolesSource, /key="roles-skeleton"/);
  assert.match(
    rolesSource,
    /className="role-gallery-tools"[\s\S]*showRoleSkeleton \?/,
  );
  assert.match(rolesSource, /<RoleGridSkeleton \/>/);
});

test("settings keep stable module navigation and account-scoped drafts", () => {
  assert.match(settingsSource, /aria-label="设置目录"/);
  assert.match(settingsSource, /settings-workspace/);
  assert.match(settingsSource, /hidden=\{tab !== "appearance"\}/);
  assert.match(settingsSource, /id="settings-models"/);
  assert.match(settingsSource, /useUnsavedChangesScope/);
  assert.match(unsavedProviderSource, /useBlocker/);
  assert.match(unsavedProviderSource, /useSceneCutBlocker/);
  assert.match(unsavedProviderSource, /useBeforeUnload/);
  assert.match(settingsSource, /AppearanceSettingsSection/);
  assert.doesNotMatch(settingsNavigationSource, /平台管理|记忆存储/);
  assert.match(settingsSource, /createAccountSessionKey\(\{ backendPath: runtime\.backendPath, accountId, sessionId \}\)/);
  assert.doesNotMatch(settingsSource, /useLiquidNavigation|SelectionInk/);
  assert.doesNotMatch(settingsSource, /消息渠道|channelsLoaded/);
  assert.doesNotMatch(settingsSource, /SettingsPageSkeleton|SettingsTabsDesktop|SettingsListMobile/);
});
