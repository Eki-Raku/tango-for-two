import assert from "node:assert/strict";
import test from "node:test";
import { buildRoleSavePayload, createDefaultRole } from "../../../app/stores/role/roleSavePayload.ts";

const role = {
  ...createDefaultRole(),
  role_id: 59,
  profile_revision: 4,
  interaction_mode: "scene",
  source_work: "合成作品",
  role_name: "合成角色",
  avatar_url: "t2-local-media:fixture",
};

test("ordinary profile saves submit the version and editable text without media or personality", () => {
  const payload = buildRoleSavePayload(role, false, false);
  assert.equal(payload.role_id, 59);
  assert.equal(payload.profile_revision, 4);
  assert.equal(payload.role_name, "合成角色");
  for (const field of ["avatar_url", "base_point", "event_deltas", "interaction_mode"]) {
    assert.equal(Object.hasOwn(payload, field), false, field);
  }
});

test("creating a role includes its chosen interaction mode and source without an existing revision", () => {
  const payload = buildRoleSavePayload(role, false, true);
  assert.equal(payload.interaction_mode, "scene");
  assert.equal(payload.source_work, "合成作品");
  assert.equal(Object.hasOwn(payload, "role_id"), false);
  assert.equal(Object.hasOwn(payload, "profile_revision"), false);
});
