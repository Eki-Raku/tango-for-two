import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";


const panelSource = readSourceFamily(
  new URL("../../../../app/components/role/RelationshipCognitionPanel.tsx", import.meta.url),
  "utf8",
);
const roleEditSource = readSourceFamily(
  new URL("../../../../app/pages/RoleEdit/RoleEdit.tsx", import.meta.url),
  "utf8",
);


test("RoleEdit links to capabilities where scoped cognition management is mounted", () => {
  const section = readSourceFamily(new URL("../../../../app/pages/Capabilities/RelationshipSection.tsx", import.meta.url), "utf8");
  assert.match(roleEditSource, /navigate\(`\/capabilities\/\$\{routeRoleId\}`\)/);
  assert.match(section, /<RelationshipCognitionPanel roleId=\{routeRoleId\}/);
});


test("relationship cognition panel supports read correct forget confirm and undo", () => {
  assert.match(panelSource, /relationshipApi\.fetchCognition/);
  assert.match(panelSource, /relationshipApi\.correctCognition/);
  assert.match(panelSource, /relationshipApi\.forgetCognition/);
  assert.match(panelSource, /relationshipApi\.confirmCognitionHypothesis/);
  assert.match(panelSource, /relationshipApi\.undoCognitionAction/);
  assert.match(panelSource, /TA 对你的了解/);
  assert.match(panelSource, /待你确认的猜测/);
  assert.match(panelSource, /更正/);
  assert.match(panelSource, /忘记/);
  assert.match(panelSource, /撤销/);
  assert.match(panelSource, /ThemedDialog/);
});
