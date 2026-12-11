import assert from "node:assert/strict";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

// 终态处置逻辑迁至 useWorkshopTaskOutcome 后，契约断言统一走 family 读取。
const source = readSourceFamily(new URL("../../../../app/features/role-workshop/WorkshopShell.tsx", import.meta.url));

test("failed workshop tasks are surfaced before intent-dependent branching", () => {
  const failedIndex = source.indexOf('env.state === "failed"');
  const intentGuardMatch = /if \(!env \|\| !intent\) return|if \(!intent\) return/.exec(source);
  const intentGuardIndex = intentGuardMatch?.index ?? -1;

  assert.ok(failedIndex > 0, "WorkshopShell should handle failed terminal tasks");
  assert.ok(intentGuardIndex > 0, "WorkshopShell should still guard success branching by intent");
  assert.ok(
    failedIndex < intentGuardIndex,
    "failed task errors must be shown even if pending intent was cleared",
  );
  const failedBlock = source.slice(failedIndex, intentGuardIndex);
  assert.match(failedBlock, /setError\(\s*resolveWorkshopError\(/);
  assert.match(failedBlock, /env\.error/);
  assert.doesNotMatch(source, /code:\s*err\.error_code,\s*message:\s*err\.error_message/s);
});

test("role creation retains the avatar task returned by the single create request", () => {
  assert.match(source, /avatarTaskStarted = Boolean\(env.data.avatar_task\?\.task_id\)/);
  assert.match(source, /generateAvatar=\{draft.step3.generateAvatar\}/);
  assert.match(source, /onGenerateAvatarChange=/);
});
