import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readApiSource } from "../../../helpers/apiSourceForTests.mjs";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";


const roleControllerSource = readSourceFamily(new URL("../../../../app/pages/RoleEdit/RoleEdit.tsx", import.meta.url), "utf8");
const capabilitySource = readFileSync(new URL("../../../../app/pages/Capabilities/RelationshipSection.tsx", import.meta.url), "utf8");
const roleEditSource = roleControllerSource + capabilitySource;
const apiSource = readApiSource();
const legacyStageField = ["stage", "summary"].join("_");

const ordinaryTrackLabels = [
  "朋友",
  "恋人",
  "当作孩子 / 女儿 / 儿子照顾",
  "长辈 / 监护者式陪伴",
  "兄弟姐妹式陪伴",
  "师生 / 引导者",
  "自定义关系",
];

test("relationship API exposes policy fetch and one-way intimacy enable wrapper", () => {
  assert.match(apiSource, /export type RelationshipTrack\s*=/);
  for (const track of [
    "companion",
    "friendship",
    "romantic",
    "familial_child",
    "familial_parent",
    "familial_sibling",
    "mentor",
    "custom",
  ]) {
    assert.match(apiSource, new RegExp(`"${track}"`));
  }
  assert.match(apiSource, /export const relationshipApi/);
  assert.match(apiSource, /fetchPolicy\(roleId: number/);
  assert.match(apiSource, /request<RelationshipPolicyResponse>\(`\/relationship\/policy\?role_id=\$\{encodeURIComponent\(String\(roleId\)\)\}`/);
  assert.match(apiSource, /allow_intimate_relationship\?: boolean/);
  assert.match(apiSource, /intimacy_setting_locked\?: boolean/);
  assert.match(apiSource, /export type RelationshipStageContract/);
  assert.match(apiSource, /relationship_stage_contract\?: RelationshipStageContract/);
  assert.match(apiSource, /export type RelationshipStageExplanation/);
  assert.match(apiSource, /relationship_stage_explanation\?: RelationshipStageExplanation/);
  assert.match(apiSource, /enableIntimacy\(roleId: number,\s*backendPath\?: string/);
  assert.match(apiSource, /request<RelationshipPolicyResponse>\("\/relationship\/intimacy"/);
  assert.match(apiSource, /method: "PUT"/);
  assert.match(apiSource, /allow_intimate_relationship: true/);
  assert.doesNotMatch(apiSource, /updateIntimacyAllowed/);
  assert.doesNotMatch(apiSource, /updateTrack\(roleId: number,\s*relationshipTrack: RelationshipTrack/);
  assert.doesNotMatch(apiSource, /updateRelationshipTrack:\s*relationshipApi\.updateTrack/);
  assert.doesNotMatch(apiSource, /"\/relationship\/track"/);
});

test("role edit confirms irreversible intimacy enable without rendering a reversal flow", () => {
  assert.match(roleEditSource, /relationshipApi/);
  assert.match(roleEditSource, /fetchPolicy\(routeRoleId,\s*runtime\.backendPath\)/);
  assert.match(roleEditSource, /const requestedRoleId = routeRoleId/);
  assert.match(roleEditSource, /enableIntimacy\(\s*requestedRoleId,\s*runtime\.backendPath,\s*activeRelationshipView\.intimacyBoundary,\s*\)/);
  assert.match(roleEditSource, /relationshipRequestKeyRef\.current !== requestKey/);
  assert.match(roleEditSource, /允许形成亲密关系/);
  assert.match(roleEditSource, /开启后不可关闭/);
  assert.match(capabilitySource, /<RelationshipCognitionPanel/);
  assert.doesNotMatch(capabilitySource, /relationshipSummaryInfo\?\.text/);
  assert.match(roleEditSource, /relationship_stage_explanation \?\? null/);
  assert.match(roleEditSource, /相处进展/);
  assert.doesNotMatch(roleEditSource, /multidimensional_evidence/);
  assert.doesNotMatch(roleEditSource, new RegExp(legacyStageField));
  assert.match(roleEditSource, /<T2Checkbox/);
  assert.match(roleEditSource, /variant="switch"/);
  assert.match(roleEditSource, /aria-label="是否允许形成亲密关系"/);
  assert.match(roleEditSource, /onCheckedChange=\{handleIntimacySwitchChange\}/);
  assert.match(roleEditSource, /intimacySettingLocked/);
  assert.match(
    roleEditSource,
    /disabled=\{!canManage \|\| relationshipLoading \|\| relationshipSaving \|\| !activeRelationshipView \|\| intimacySettingLocked\}/,
  );
  assert.match(roleEditSource, /允许形成亲密关系？/);
  assert.match(roleEditSource, /一旦开启将不可关闭/);
  assert.doesNotMatch(capabilitySource, /<RelationshipLifecyclePanel/);
  assert.doesNotMatch(roleEditSource, /onCheckedChange=\{setAllowIntimateRelationship\}/);
  assert.doesNotMatch(roleEditSource, /保存亲密关系设置/);
});

test("ordinary role edit does not expose manual relationship track or stage writes", () => {
  assert.doesNotMatch(roleEditSource, /relationshipTrackDraft/);
  assert.doesNotMatch(roleEditSource, /RELATIONSHIP_TRACK_OPTIONS/);
  assert.doesNotMatch(roleEditSource, /relationship-track/);
  assert.doesNotMatch(roleEditSource, /关系轨道/);
  assert.doesNotMatch(roleEditSource, /relationshipApi\.updateTrack/);
  assert.doesNotMatch(roleEditSource, /setRelationshipTrack/);
  assert.doesNotMatch(roleEditSource, /updateStage|relationshipStageDraft|setRelationshipStage/);
  assert.doesNotMatch(roleEditSource, /relationship_track\?\.type\s*===\s*"romantic"/);
  assert.doesNotMatch(roleEditSource, /之后仍可回到普通陪伴/);

  for (const label of ordinaryTrackLabels) {
    assert.doesNotMatch(roleEditSource, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});
