import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const hookUrl = new URL("../../../../app/components/chat/useRelationshipContinuity.ts", import.meta.url);
const modelUrl = new URL("../../../../app/components/chat/relationshipContinuityModel.ts", import.meta.url);
const sheetUrl = new URL("../../../../app/components/chat/RelationshipContinuitySheet.tsx", import.meta.url);
const chatUrl = new URL("../../../../app/pages/Chat/Chat.tsx", import.meta.url);

const hookSource = existsSync(hookUrl) ? readSourceFamily(hookUrl, "utf8") : "";
const modelSource = readSourceFamily(modelUrl, "utf8");
const sheetSource = existsSync(sheetUrl) ? readSourceFamily(sheetUrl, "utf8") : "";
const chatSource = readSourceFamily(chatUrl, "utf8");

test("relationship continuity reads both existing facts without creating a write path", () => {
  assert.ok(hookSource, "useRelationshipContinuity.ts should exist");
  assert.match(hookSource, /relationshipApi\.fetchPolicy/);
  assert.match(hookSource, /memoryApi\.fetchDashboard/);
  assert.match(hookSource, /Promise\.allSettled/);
  assert.doesNotMatch(hookSource, /enableIntimacy|updateMemory|generateDiary|sync\(/);
});

test("relationship continuity scopes cache and stale-response fencing by backend account and role", () => {
  assert.match(hookSource, /accountId/);
  assert.match(hookSource, /roleId/);
  assert.match(hookSource, /backendPath/);
  assert.match(hookSource, /scopeKey/);
  assert.match(hookSource, /requestIdRef/);
  assert.match(hookSource, /requestIdRef\.current !== requestId/);
  assert.match(hookSource, /state\.scopeKey === scopeKey/);
  assert.match(hookSource, /continuityCache/);
});

test("relationship continuity keeps partial results and reports failures independently", () => {
  assert.match(hookSource, /resolveContinuityResults/);
  assert.match(modelSource, /relationshipResult\.status === "fulfilled"/);
  assert.match(modelSource, /dashboardResult\.status === "fulfilled"/);
  assert.match(modelSource, /relationshipFailed/);
  assert.match(modelSource, /dashboardFailed/);
});

test("reopening the relationship sheet revalidates data without clearing cached content", () => {
  assert.match(hookSource, /const refresh = useCallback/);
  assert.match(hookSource, /return \{[\s\S]*refresh/);
  assert.match(sheetSource, /onOpenChange=\{handleOpenChange\}/);
  assert.match(sheetSource, /if \(next\) void refresh\(\)/);
});

test("relationship sheet exposes the authoritative summary and read-only deep links", () => {
  assert.ok(sheetSource, "RelationshipContinuitySheet.tsx should exist");
  assert.match(sheetSource, /T2Button/);
  assert.match(sheetSource, /relationship_summary\?\.text/);
  assert.doesNotMatch(sheetSource, /relationship_policy\.stage|relationship_track\.type/);
  assert.match(sheetSource, /selectRecentMemories/);
  assert.match(sheetSource, /selectLatestDiary/);
  assert.match(sheetSource, /to="\/memory"/);
  assert.match(sheetSource, /to="\/diary"/);
  assert.match(sheetSource, /aria-label="打开记忆与日记"/);
  assert.match(sheetSource, /记忆与日记/);
  assert.match(sheetSource, /最近记忆/);
  assert.match(sheetSource, /最近的日记/);
  assert.match(sheetSource, /diaryRecordHref\(latestDiary\)/);
  assert.match(sheetSource, /\/memory\?role_id=\$\{roleId\}&memory_id=/);
  assert.doesNotMatch(sheetSource, /memoryApi\.(updateMemory|forgetMemory|getMemoryProvenance)/);
});

test("chat wires the relationship sheet beside role presence with account and role isolation", () => {
  assert.match(chatSource, /RelationshipContinuitySheet/);
  assert.match(chatSource, /accountId=\{user\?\.user_id \?\? ""\}/);
  assert.match(chatSource, /roleId=\{config\.roleId\}/);
  assert.match(chatSource, /backendPath=\{config\.backendPath\}/);
  assert.match(chatSource, /roleName=\{roleDisplayName\}/);
});
