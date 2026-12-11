import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { createFreshDraft } from "../../../../app/features/role-workshop/draftStore.ts";
import { computeProfileHash } from "../../../../app/features/role-workshop/hashUtils.ts";
import { profileFromDraft } from "../../../../app/features/role-workshop/workshopCreatePayload.ts";

test("single memory supplement preserves full recent context while keeping the 64 item limit", async () => {
  const exports = {};
  const code = ts.transpileModule(readFileSync(new URL("../../../../app/features/role-workshop/hooks/useMemorySupplement.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function("require", "exports", code)(name => {
    if (name === "react") return { useRef: current => ({ current }), useState: value => [value, () => {}], useCallback: fn => fn, useEffect: () => {} };
    if (name === "~/features/access/AccessProvider") return { useAccess: () => ({ can: () => true }) };
    if (name === "../hashUtils") return { computeProfileHash };
    if (name === "../workshopCreatePayload") return { profileFromDraft };
    throw new Error(`Unexpected import: ${name}`);
  }, exports);
  const draft = createFreshDraft();
  draft.stage = 3;
  const candidates = Array.from({ length: 65 }, (_, index) => ({ content: `${index}:` + "记忆正文".repeat(2000) + "尾部独有线索" }));
  draft.step3Result = { memoryCandidates: candidates };
  let input;
  const hook = exports.useMemorySupplement({
    task: { startMemory: async value => { input = value; return { taskId: "synthetic-task" }; } },
    draftRef: { current: draft }, busy: false,
    setDraft: () => {}, persist: () => {}, setPendingIntent: () => {}, setError: () => {},
  });
  await hook.generate();
  assert.equal(input.single, true);
  assert.deepEqual(input.existingMemories, candidates.slice(-64));
});
