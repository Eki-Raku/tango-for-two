import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readSourceFamily } from "../../helpers/readSourceFamily.mjs";

// Cross-cutting UI source assertions that survived the retirement of the
// legacy workshopLayoutSource.test.mjs. These guard non-workshop concerns
// (top-level navigation + text encoding regressions) and must not be folded
// back into workshop-specific test files.

const mainLayoutSource = readSourceFamily(
  new URL("../../../app/components/navigation/CompanionNavigation.tsx", import.meta.url),
  "utf8",
);
// 导航项集中在场景表里（指南 G-M10），MainLayout 只引用它。
const sceneTableSource = readFileSync(
  new URL("../../../app/components/navigation/sceneTable.ts", import.meta.url),
  "utf8",
);
const settingsSource = readSourceFamily(
  new URL("../../../app/pages/Settings/Settings.tsx", import.meta.url),
  "utf8",
);

const mojibakePattern = /鍋|鏉|妯|绠|甯|璇|鎼|姝|濠|灏|寮|鏄|澶|锛|涓|瀹|勾|箍|氭|宸|烘|粺|堕|斿|瀛|厤|缃|�/;

test("main role navigation points to the roles list rather than the workshop", () => {
  assert.match(mainLayoutSource, /path: "\/roles", label: "角色"/);
  assert.match(sceneTableSource, /\{\s*path:\s*"\/roles"\s*,\s*title:\s*"角色"\s*,\s*glyph:\s*"roles"/);
  assert.doesNotMatch(sceneTableSource, /path:\s*"\/workshop"/);
  assert.doesNotMatch(mainLayoutSource, /resolveNavPath/);
});

test("settings surface does not contain mojibake text", () => {
  assert.doesNotMatch(settingsSource, mojibakePattern);
});
