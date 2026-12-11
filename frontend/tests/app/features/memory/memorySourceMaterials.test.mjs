import assert from "node:assert/strict";
import test from "node:test";
import { shouldReadMemoryMaterials, unavailableMemoryMaterialText, emptyMemoryMaterialsText, memoryMaterialDate } from "../../../../app/features/memory/memorySourceMaterialsModel.ts";
import { createProvenanceRequestGuard } from "../../../../app/features/memory/memoryProvenanceRequests.ts";

test("memory material reads need declared sources or a life record, never an unrelated conversation", () => {
  const record = { id: 1, content: "synthetic", memory_type: "long_term" };
  const provenance = { source_summary: { conversation_sources: [{ kind: "conversation", label: "message" }], memory_sources: [] }, audits: [] };
  assert.equal(shouldReadMemoryMaterials(record, provenance, false), false);
  assert.equal(shouldReadMemoryMaterials(record, provenance, true), true);
  assert.equal(shouldReadMemoryMaterials({ ...record, source_memory_ids: [2] }, provenance, false), true);
  assert.equal(shouldReadMemoryMaterials(record, { ...provenance, source_summary: { ...provenance.source_summary, memory_sources: [{ kind: "memory", label: "material" }] } }, false), true);
});

test("unverifiable source reasons stay explicit and never promise current or historical content", () => {
  assert.match(unavailableMemoryMaterialText("missing_source"), /已不存在或不再允许查看/);
  const changed = unavailableMemoryMaterialText("source_changed");
  assert.equal(changed, "来源记忆版本已变化，无法核对当时的资料。");
  assert.doesNotMatch(changed, /纠正/);
  assert.match(unavailableMemoryMaterialText("source_expired"), /已过期/);
  assert.match(unavailableMemoryMaterialText("source_ineligible"), /已失效或不再允许查看/);
  for (const reason of ["missing_source", "source_changed", "source_expired", "source_ineligible"])
    assert.match(unavailableMemoryMaterialText(reason), /无法核对当时的资料/);
  const unverifiable = emptyMemoryMaterialsText("unverifiable_source_snapshot");
  assert.equal(unverifiable, "来源记忆的当时修订无法可靠核查，暂不展示资料。");
  assert.doesNotMatch(unverifiable, /没有保存|没有登记/);
  assert.equal(emptyMemoryMaterialsText("no_declared_sources"), "这条记忆没有登记来源记忆资料。");
});

test("source timestamps preserve unknown time and cannot crash on invalid ranges", () => {
  assert.equal(memoryMaterialDate(null), undefined);
  assert.equal(memoryMaterialDate(Number.NaN), undefined);
  assert.equal(memoryMaterialDate(1e20), undefined);
  assert.equal(memoryMaterialDate(0), "1970-01-01T00:00:00.000Z");
});

test("closing or changing the owner/revision/world rejects pending source pages including ABA reopen", () => {
  const guard = createProvenanceRequestGuard(); let current = "account-A/session-A/backend-A/role-A/world-A/revision-A";
  const first = guard.begin(current, () => current);
  current = "account-B/session-B/backend-B/role-B/world-B/revision-B";
  assert.equal(first(), false);
  current = "account-A/session-A/backend-A/role-A/world-A/revision-A";
  guard.invalidate(); const reopened = guard.begin(current, () => current);
  assert.equal(first(), false); assert.equal(reopened(), true);
  guard.invalidate(); assert.equal(reopened(), false);
});
