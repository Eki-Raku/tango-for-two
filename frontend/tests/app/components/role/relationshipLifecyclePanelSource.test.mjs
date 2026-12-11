import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";


const here = path.dirname(fileURLToPath(import.meta.url));
const roleEditSource = readSourceFamily(
  path.resolve(here, "../../../../app/pages/RoleEdit/RoleEdit.tsx"),
  "utf8",
);


test("capabilities uses one-way intimacy opt-in without reversal trigger", () => {
  const section = readSourceFamily(path.resolve(here, "../../../../app/pages/Capabilities/RelationshipSection.tsx"), "utf8");
  const page = readSourceFamily(path.resolve(here, "../../../../app/pages/Capabilities/Capabilities.tsx"), "utf8");
  assert.match(roleEditSource, /navigate\(`\/capabilities\/\$\{routeRoleId\}`\)/);
  assert.doesNotMatch(section, /<RelationshipLifecyclePanel/);
  assert.doesNotMatch(section, /结束亲密关系/);
  assert.match(section, /开启后不可关闭/);
  assert.match(page, /key=\{preferenceRevision\}/);
  assert.match(page, /setRelationshipReloadGeneration/);
});
