import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const rolesSource = readSourceFamily(new URL("../../../../app/pages/Roles/Roles.tsx", import.meta.url), "utf8");
const roleEditSource = readSourceFamily(new URL("../../../../app/pages/RoleEdit/RoleEdit.tsx", import.meta.url), "utf8");
const cssSource = readFileSync(new URL("../../../../app/pages/Roles/Roles.css", import.meta.url), "utf8");

test("roles use a bounded mobile snap rail instead of page-width padding", () => {
  assert.match(rolesSource, /role-mobile-snap-rail/);
  assert.match(cssSource, /scroll-snap-type: x mandatory/);
  assert.match(cssSource, /@media \(max-width: 639px\)[\s\S]*\.role-mobile-snap-rail/);
  assert.match(cssSource, /overscroll-behavior-x: contain/);
});

test("role edit keeps core identity before optional media settings on mobile", () => {
  assert.match(roleEditSource, /role-profile-reading/);
  assert.match(roleEditSource, /currentRole\[field.key\]/);
  assert.match(roleEditSource, /角色名称/);
  assert.match(roleEditSource, /currentRole.source_work/);
  assert.match(roleEditSource, /<RoleEditMediaSettings scope=\{scope\}/);
  assert.match(roleEditSource, /<Dialog open=\{open && !currentRole\.archived_at\}[\s\S]*<DialogTitle>生成角色图片<\/DialogTitle>/);
  assert.match(roleEditSource, /navigate\(`\/capabilities\/\$\{routeRoleId\}`\)/);
  assert.doesNotMatch(roleEditSource, /<RelationshipLifecyclePanel|<RelationshipCognitionPanel/);
  assert.ok(
    roleEditSource.indexOf("角色名称") < roleEditSource.indexOf("<RoleEditMediaSettings"),
    "identity remains visible before optional avatar settings",
  );
  assert.ok(roleEditSource.lastIndexOf("{TEXT_FIELDS.map") < roleEditSource.indexOf("<RoleEditMediaSettings"),
    "core role information precedes media without an empty avatar column");
  assert.doesNotMatch(roleEditSource, /xl:grid-cols-\[200px_1fr\]/);
});
