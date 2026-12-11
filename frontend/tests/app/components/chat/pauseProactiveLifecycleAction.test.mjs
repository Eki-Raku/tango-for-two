import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { readCssSource } from "../../../helpers/appCssSourceForTests.mjs";


const source = readFileSync(
  new URL("../../../../app/components/chat/PauseProactiveLifecycleAction.tsx", import.meta.url),
  "utf8",
);
const dialogSource = readFileSync(
  new URL("../../../../app/components/ui/themed-dialog.tsx", import.meta.url),
  "utf8",
);
const styleSource = readCssSource(
  new URL("../../../../app/styles/t2/dialogs.css", import.meta.url),
);


test("pause action owns one-time preview, exact-session confirmation, and local fixed impact copy", () => {
  assert.match(source, /relationshipLifecycleApi\.previewPauseProactive/);
  assert.match(source, /relationshipLifecycleApi\.execute/);
  assert.match(source, /expectedSessionId:\s*sessionId/);
  assert.match(source, /lifecycleImpactItems\("pause_proactive",\s*preview\.impact_items\)/);
  assert.match(source, /<ThemedDialog/);
  assert.match(source, /先别主动联系我/);
  assert.match(source, /本次预览 10 分钟内有效，只能确认一次/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|console\./);
});


test("the confirmation dialog remains interactive when opened from a modal relationship sheet", () => {
  assert.match(dialogSource, /<DialogContent presentation="themed"/);
  assert.match(styleSource, /\.theme-dialog-backdrop-custom\s*\{[^}]*pointer-events:\s*auto;/s);
});


test("pause action is hidden unless the preference is explicitly enabled and reports completion", () => {
  assert.match(source, /if \(!canPauseProactiveContact\(proactiveEnabled\)\) return null/);
  assert.match(source, /onCompleted\(result\)/);
  assert.match(source, /历史内容和关系状态都不会改变/);
});
