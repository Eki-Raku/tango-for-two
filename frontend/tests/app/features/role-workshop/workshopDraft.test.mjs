import assert from "node:assert/strict";
import test from "node:test";

import {
  createFreshDraft,
  loadDraft,
  saveDraft,
  clearDraft,
  isSchemaCompatible,
  shouldPromptForDraftRestore,
  storageKey,
} from "../../../../app/features/role-workshop/draftStore.ts";

const ACCOUNT_SCOPE_A = JSON.stringify(["https://api.game.example", "account-a"]);
const ACCOUNT_SCOPE_B = JSON.stringify(["https://api.game.example", "account-b"]);

class MemStorage {
  constructor() { this.data = new Map(); }
  getItem(k) { return this.data.has(k) ? this.data.get(k) : null; }
  setItem(k, v) { this.data.set(k, String(v)); }
  removeItem(k) { this.data.delete(k); }
}

test("createFreshDraft initializes a stage-1 local default", () => {
  const draft = createFreshDraft();
  assert.equal(draft.stage, 1);
  assert.equal(draft.immersion, true);
  assert.equal(draft.name, "");
  assert.equal(draft.step1Result, null);
  assert.equal(draft.activeTask, null);
  assert.equal(draft.step3.generateAvatar, true);
  assert.deepEqual(draft.step3.selectedStickerUrls, []);
});

test("active task round-trips for refresh recovery", () => {
  const storage = new MemStorage();
  const draft = createFreshDraft();
  draft.name = "芙莉莲";
  draft.sourceWork = "葬送的芙莉莲";
  draft.activeTask = {
    taskId: "profile-1",
    taskKind: "profile",
    intent: {
      kind: "profile",
      input: { name: draft.name, sourceWork: draft.sourceWork, immersion: true },
    },
  };
  saveDraft(storage, draft, ACCOUNT_SCOPE_A);
  assert.deepEqual(loadDraft(storage, ACCOUNT_SCOPE_A)?.activeTask, draft.activeTask);
});

test("malformed active task is discarded without losing the draft", () => {
  const storage = new MemStorage();
  const draft = createFreshDraft();
  draft.name = "芙莉莲";
  draft.activeTask = { taskId: "", taskKind: "profile", intent: { kind: "profile" } };
  storage.setItem(storageKey(ACCOUNT_SCOPE_A), JSON.stringify(draft));
  const loaded = loadDraft(storage, ACCOUNT_SCOPE_A);
  assert.equal(loaded?.name, "芙莉莲");
  assert.equal(loaded?.activeTask, null);
});

test("saveDraft + loadDraft round-trips state", () => {
  const storage = new MemStorage();
  const draft = createFreshDraft();
  draft.name = "丛雨";
  const originalUpdatedAt = draft.updatedAt;
  saveDraft(storage, draft, ACCOUNT_SCOPE_A);
  // saveDraft must NOT mutate the input
  assert.equal(draft.updatedAt, originalUpdatedAt);
  const loaded = loadDraft(storage, ACCOUNT_SCOPE_A);
  assert.ok(loaded);
  // updatedAt is refreshed by saveDraft; everything else should match
  const { updatedAt: loadedTs, ...loadedRest } = loaded;
  const { updatedAt: draftTs, ...draftRest } = draft;
  assert.deepEqual(loadedRest, draftRest);
  assert.ok(loadedTs >= draftTs);
});

for (const avatarMetadata of [
  { avatarTaskId: "synthetic-avatar-task" },
  { avatarTaskId: null },
  { avatarTaskId: null, avatarStartUnconfirmed: true },
]) {
  test(`creation receipt round-trips explicit avatar handshake ${JSON.stringify(avatarMetadata)}`, () => {
    const storage = new MemStorage();
    const draft = createFreshDraft();
    draft.creationReceipt = { characterId: 101, name: "合成角色", ...avatarMetadata };
    assert.equal(saveDraft(storage, draft, ACCOUNT_SCOPE_A), true);
    assert.deepEqual(loadDraft(storage, ACCOUNT_SCOPE_A)?.creationReceipt, draft.creationReceipt);
    assert.deepEqual(loadDraft(storage, ACCOUNT_SCOPE_A)?.creationReceipt, draft.creationReceipt,
      "repeated restoration preserves the optional task identity");
  });
}

test("loadDraft returns null when no key present", () => {
  const storage = new MemStorage();
  assert.equal(loadDraft(storage, ACCOUNT_SCOPE_A), null);
});

test("profile search task reference survives restoration without changing manual text or account scope", () => {
  const storage = new MemStorage();
  const draft = createFreshDraft();
  const fields = ["background", "speech_pattern", "world_setting", "extra_rules"];
  draft.step1Result = {
    sourceProfileTaskId: "synthetic-profile-task", queryHash: "fixture-query",
    candidatesByField: Object.fromEntries(fields.map(field => [field, ["synthetic candidate"]])),
    summariesByField: Object.fromEntries(fields.map(field => [field, ["summary"]])),
    fieldOutcomes: Object.fromEntries(fields.map(field => [field, { state: "succeeded" }])),
    roleNameEn: "Test Hero", baseValues: {}, eventDeltas: [],
  };
  draft.step2.selections.extra_rules = { value: "Manual rules retained", summary: "Manual" };
  saveDraft(storage, draft, ACCOUNT_SCOPE_A);
  const restored = loadDraft(storage, ACCOUNT_SCOPE_A);
  assert.equal(restored.step1Result.sourceProfileTaskId, "synthetic-profile-task");
  assert.deepEqual(restored.step2.selections.extra_rules, draft.step2.selections.extra_rules);
  assert.equal(loadDraft(storage, ACCOUNT_SCOPE_B), null);
});

test("loadDraft returns null when schemaVersion mismatch", () => {
  const storage = new MemStorage();
  storage.setItem(storageKey(ACCOUNT_SCOPE_A), JSON.stringify({ schemaVersion: 999 }));
  assert.equal(loadDraft(storage, ACCOUNT_SCOPE_A), null);
});

test("isSchemaCompatible accepts only the current draft schema", () => {
  assert.equal(isSchemaCompatible({ schemaVersion: createFreshDraft().schemaVersion }), true);
  assert.equal(isSchemaCompatible({ schemaVersion: 2 }), false);
  assert.equal(isSchemaCompatible({ schemaVersion: 0 }), false);
  assert.equal(isSchemaCompatible({}), false);
});

test("clearDraft removes the key", () => {
  const storage = new MemStorage();
  saveDraft(storage, createFreshDraft(), ACCOUNT_SCOPE_A);
  clearDraft(storage, ACCOUNT_SCOPE_A);
  assert.equal(storage.getItem(storageKey(ACCOUNT_SCOPE_A)), null);
});

test("loadDraft returns null when JSON is corrupt", () => {
  const storage = new MemStorage();
  storage.setItem(storageKey(ACCOUNT_SCOPE_A), "{not json");
  assert.equal(loadDraft(storage, ACCOUNT_SCOPE_A), null);
});

test("loadDraft defaults old drafts to AI avatar generation", () => {
  const storage = new MemStorage();
  const draft = createFreshDraft();
  delete draft.step3.generateAvatar;
  storage.setItem(storageKey(ACCOUNT_SCOPE_A), JSON.stringify(draft));
  const loaded = loadDraft(storage, ACCOUNT_SCOPE_A);
  assert.ok(loaded);
  assert.equal(loaded.step3.generateAvatar, true);
});

test("loadDraft safely defaults additive sticker discovery fields", () => {
  const storage = new MemStorage();
  const draft = createFreshDraft();
  draft.stage = 2;
  draft.step1Result = {
    candidatesByField: {
      background: ["背景"],
      appearance: ["外貌"],
      speech_pattern: ["口癖"],
      world_setting: ["世界"],
      extra_rules: ["规则"],
    },
    summariesByField: {
      background: [], appearance: [], speech_pattern: [], world_setting: [], extra_rules: [],
    },
    fieldOutcomes: {},
    roleNameEn: "",
    baseValues: {},
    eventDeltas: [],
    appearanceReferences: [],
    queryHash: "legacy",
  };
  delete draft.step1Result.stickerReferences;
  delete draft.step3.selectedStickerUrls;
  storage.setItem(storageKey(ACCOUNT_SCOPE_A), JSON.stringify(draft));

  const loaded = loadDraft(storage, ACCOUNT_SCOPE_A);

  assert.ok(loaded);
  assert.deepEqual(loaded.step1Result.stickerReferences, []);
  assert.deepEqual(loaded.step3.selectedStickerUrls, []);
});

test("loadDraft preserves disabled AI avatar generation", () => {
  const storage = new MemStorage();
  const draft = createFreshDraft();
  draft.step3.generateAvatar = false;
  storage.setItem(storageKey(ACCOUNT_SCOPE_A), JSON.stringify(draft));
  const loaded = loadDraft(storage, ACCOUNT_SCOPE_A);
  assert.ok(loaded);
  assert.equal(loaded.step3.generateAvatar, false);
});

test("loadDraft adds field outcomes to an existing Step 2 draft without discarding it", () => {
  const storage = new MemStorage();
  const draft = createFreshDraft();
  draft.stage = 2;
  draft.step1Result = {
    candidatesByField: {
      background: ["已生成的背景"],
      appearance: [""],
      speech_pattern: ["已生成的口癖"],
      world_setting: ["已生成的世界"],
      extra_rules: ["已生成的规则"],
    },
    summariesByField: {
      background: ["已生成的背景"],
      appearance: [""],
      speech_pattern: ["已生成的口癖"],
      world_setting: ["已生成的世界"],
      extra_rules: ["已生成的规则"],
    },
    baseValues: { valence: 0, arousal: 0, control: 0, trust: 0, distance: 0, boundary: 0 },
    eventDeltas: [],
    appearanceReferences: [],
    queryHash: "legacy-draft",
  };
  storage.setItem(storageKey(ACCOUNT_SCOPE_A), JSON.stringify(draft));

  const loaded = loadDraft(storage, ACCOUNT_SCOPE_A);

  assert.ok(loaded?.step1Result);
  assert.equal(loaded.step1Result.candidatesByField.background[0], "已生成的背景");
  assert.equal(loaded.step1Result.fieldOutcomes.appearance, undefined);
  assert.equal(loaded.step1Result.fieldOutcomes.background.state, "succeeded");
});

test("shouldPromptForDraftRestore ignores stage-1 drafts", () => {
  const draft = createFreshDraft();
  draft.name = "昔涟";
  assert.equal(shouldPromptForDraftRestore(draft), false);
});

test("shouldPromptForDraftRestore prompts once workshop progressed past stage 1", () => {
  const draft = createFreshDraft();
  draft.stage = 2;
  assert.equal(shouldPromptForDraftRestore(draft), true);
});

test("draft storage is isolated by authenticated account owner scope", () => {
  const storage = new MemStorage();
  const draft = createFreshDraft();
  draft.name = "只属于账号 A";

  assert.equal(saveDraft(storage, draft, ACCOUNT_SCOPE_A), true);
  assert.equal(loadDraft(storage, ACCOUNT_SCOPE_A)?.name, "只属于账号 A");
  assert.equal(loadDraft(storage, ACCOUNT_SCOPE_B), null);
  assert.notEqual(storageKey(ACCOUNT_SCOPE_A), storageKey(ACCOUNT_SCOPE_B));
  assert.match(storageKey(ACCOUNT_SCOPE_A), /^t2\.workshop\.draft\.scope\./);
});

test("creation receipt keeps transactional avatar handshake across refresh", () => {
  const draft = createFreshDraft();
  draft.creationReceipt = { characterId: 42, name: "合成角色", avatarTaskId: "synthetic-job" };
  const storage = new MemStorage();
  saveDraft(storage, draft, ACCOUNT_SCOPE_A);
  assert.deepEqual(loadDraft(storage, ACCOUNT_SCOPE_A).creationReceipt, draft.creationReceipt);
});
