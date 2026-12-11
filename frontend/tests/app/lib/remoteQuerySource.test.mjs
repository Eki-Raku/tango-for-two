import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { readSourceFamily } from "../../helpers/readSourceFamily.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const chatSource = readSourceFamily(path.join(root, "app/pages/Chat/Chat.tsx"), "utf8");
const roleEditSource = readSourceFamily(path.join(root, "app/pages/RoleEdit/RoleEdit.tsx"), "utf8");

test("relationship aggregate refresh no longer rebuilds on messages.length", () => {
  assert.match(chatSource, /fetchRelationshipAggregate/);
  assert.doesNotMatch(
    chatSource,
    /messages\.length,\s*\n\s*relationshipScopeKey/,
  );
});

test("role developer access uses the shared permission in every build", () => {
  assert.doesNotMatch(roleEditSource, /DEERTUBE/);
  assert.doesNotMatch(roleEditSource, /DEVELOPER_PANEL_PASSWORD/);
  assert.doesNotMatch(roleEditSource, /isDeveloperSurfaceEnabled|platform\.usage\.view/);
  assert.match(roleEditSource, /relationship\.debug\.manage/);
});
