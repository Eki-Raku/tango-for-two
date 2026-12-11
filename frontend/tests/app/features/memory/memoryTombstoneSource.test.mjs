import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const apiSource = readSourceFamily(new URL("../../../../app/lib/api/memory.ts", import.meta.url), "utf8");
const graphSource = readSourceFamily(new URL("../../../../app/features/memory/MemoryGraphCanvas.tsx", import.meta.url), "utf8");
const pageSource = readSourceFamily(new URL("../../../../app/pages/Memory/Memory.tsx", import.meta.url), "utf8");
const storeSource = readSourceFamily(new URL("../../../../app/stores/memoryStore.ts", import.meta.url), "utf8");
const continuitySource = readSourceFamily(
  new URL("../../../../app/components/chat/RelationshipContinuitySheet.tsx", import.meta.url),
  "utf8",
);
const continuityModelSource = readSourceFamily(
  new URL("../../../../app/components/chat/relationshipContinuityModel.ts", import.meta.url),
  "utf8",
);
const provenanceSource = readSourceFamily(new URL("../../../../app/features/memory/MemoryProvenancePanel.tsx", import.meta.url));

test("S12 exposes provenance and explicit memory controls without exposing vectors", () => {
  assert.match(apiSource, /export type MemoryProvenance/);
  assert.match(apiSource, /getMemoryProvenance/);
  assert.match(apiSource, /\/memory\/entry\/\$\{id\}\/provenance/);
  assert.match(apiSource, /setMemoryAction/);
  assert.match(apiSource, /\/memory\/entry-action/);
  assert.match(apiSource, /"mark_important" \| "mark_incorrect" \| "prohibit_proactive" \| "hide_from_continuity"/);
  assert.match(apiSource, /source_summary/);
  assert.doesNotMatch(apiSource, /export type MemoryProvenanceAudit = \{\s*id:/);
  assert.doesNotMatch(apiSource, /export type MemoryProvenance = \{\s*id:/);
  assert.doesNotMatch(apiSource, /vector_id|embedding_id/);
});

test("S12 memory graph offers safe sources plus importance, incorrectness, proactive, and continuity controls", () => {
  assert.match(graphSource, /onLoadProvenance/);
  assert.match(graphSource, /onSetMemoryAction/);
  assert.match(graphSource, /查看来源/);
  assert.match(graphSource, /aria-label="重要事实"/);
  assert.match(graphSource, /aria-label="内容不正确"/);
  assert.match(graphSource, /setMemoryActionSelected\("prohibit_proactive", !value\)/);
  assert.match(graphSource, /setMemoryActionSelected\("hide_from_continuity", !value\)/);
  assert.match(continuitySource, /查看来源与管理/);
  assert.match(pageSource, /loadMemoryProvenance/);
  assert.match(pageSource, /setMemoryAction/);
  assert.match(storeSource, /setMemoryAction/);
  assert.match(graphSource, /source_summary/);
  assert.match(graphSource, /audit\.label/);
  assert.doesNotMatch(graphSource, /audit\.id/);
  assert.doesNotMatch(continuitySource, /audit\.id/);
  assert.doesNotMatch(graphSource, /audit\.action/);
});

test("S12 memory graph ignores stale asynchronous source-management responses after selection changes", () => {
  assert.match(graphSource, /selectedOperationIdRef/);
  assert.match(graphSource, /selectMemoryNode/);
  assert.ok(
    [...graphSource.matchAll(/selectedOperationIdRef\.current === operationId/g)].length >= 4,
    "each graph source-management operation must guard its asynchronous completion by selection epoch",
  );
});

test("relationship continuity delegates management to the existing scoped memory detail", () => {
  assert.match(continuitySource, /查看来源与管理/);
  assert.match(continuitySource, /\/memory\?role_id=\$\{roleId\}&memory_id=\$\{memory.id\}/);
  assert.doesNotMatch(continuitySource, /memoryApi\.(getMemoryProvenance|updateMemory|forgetMemory|setMemoryAction)/);
  assert.match(pageSource, /requestedMemoryId=\{requestedMemoryId\}/);
  assert.match(graphSource, /nodeById.has\(requestedMemoryId\)/);
  assert.match(graphSource, /selectedId !== requestedMemoryId/);
  assert.match(graphSource, /openedRequestRef/);
  assert.match(graphSource, /确认永久遗忘/);
  assert.match(provenanceSource, /source_summary/);
  assert.match(provenanceSource, /audit\.label/);
  assert.match(continuityModelSource, /continuity_hidden/);
});

test("S12 incorrectness undo removes the marker without promising restored eligibility", () => {
  assert.match(storeSource, /action === "mark_incorrect"/);
  assert.match(storeSource, /已标记为不正确，TA 不会再将其用于模型、主动联系或向量召回。/);
  assert.match(storeSource, /已撤销不正确标记。/);
  assert.doesNotMatch(storeSource, /已恢复为可用事实。/);
  assert.match(graphSource, /setMemoryActionSelected\("mark_incorrect", value\)/);
  assert.match(continuitySource, /\/memory\?role_id=\$\{roleId\}&memory_id=/);
});
