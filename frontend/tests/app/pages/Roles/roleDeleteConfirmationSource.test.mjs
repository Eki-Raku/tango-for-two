import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const rolesPageSource = readFileSync(new URL("../../../../app/pages/Roles/Roles.tsx", import.meta.url), "utf8");

test("delete confirmation binds the explicit role, account session and server confirmation", () => {
  assert.match(
    rolesPageSource,
    /await deleteRole\(pendingDeleteRole\.id, runtime\.backendPath, proof, sessionId\)/,
  );
  assert.match(rolesPageSource, /pendingDeleteRole\.sessionId === sessionId/);
  assert.match(rolesPageSource, /pendingDeleteRole\.id === activeCardId/);
});
