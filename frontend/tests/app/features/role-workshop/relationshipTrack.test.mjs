import assert from "node:assert/strict";
import test from "node:test";

import { createFreshDraft, loadDraft, storageKey } from "../../../../app/features/role-workshop/draftStore.ts";
import { buildWorkshopCreatePayload } from "../../../../app/features/role-workshop/workshopCreatePayload.ts";
import { DEFAULT_ALLOW_INTIMATE_RELATIONSHIP } from "../../../../app/features/role-workshop/relationshipTrackOptions.ts";

const ACCOUNT_SCOPE = JSON.stringify(["https://api.game.example", "account-a"]);

class MemStorage {
  constructor() { this.data = new Map(); }
  getItem(k) { return this.data.has(k) ? this.data.get(k) : null; }
  setItem(k, v) { this.data.set(k, String(v)); }
  removeItem(k) { this.data.delete(k); }
}

function completeDraft(allowIntimateRelationship = false) {
  const draft = createFreshDraft();
  draft.stage = 3;
  draft.name = "绫";
  draft.sourceWork = "测试作品";
  draft.step1Result = {
    candidatesByField: {
      background: ["背景"],
      appearance: ["外貌"],
      speech_pattern: ["谈吐"],
      world_setting: ["世界"],
      extra_rules: ["规则"],
    },
    summariesByField: {
      background: ["背景摘要"],
      appearance: ["外貌摘要"],
      speech_pattern: ["谈吐摘要"],
      world_setting: ["世界摘要"],
      extra_rules: ["规则摘要"],
    },
    fieldOutcomes: {
      background: { state: "succeeded", reason_code: "", reason_message: "", retryable: false },
      appearance: { state: "succeeded", reason_code: "", reason_message: "", retryable: false },
      speech_pattern: { state: "succeeded", reason_code: "", reason_message: "", retryable: false },
      world_setting: { state: "succeeded", reason_code: "", reason_message: "", retryable: false },
      extra_rules: { state: "succeeded", reason_code: "", reason_message: "", retryable: false },
    },
    roleNameEn: "Aya",
    baseValues: { valence: 0, arousal: 0, control: 0, trust: 0, distance: 0, boundary: 0 },
    eventDeltas: [],
    appearanceReferences: [],
    stickerReferences: [
      { url: "/uploads/roles/workshop-reference-one.png", mime_type: "image/png", title: "挥手" },
      { url: "/uploads/roles/workshop-reference-two.webp", mime_type: "image/webp", title: "点头" },
    ],
    queryHash: "query",
  };
  draft.step2.selections = {
    background: { value: "背景", summary: "背景摘要" },
    appearance: { value: "外貌", summary: "外貌摘要" },
    speech_pattern: { value: "谈吐", summary: "谈吐摘要" },
    world_setting: { value: "世界", summary: "世界摘要" },
    extra_rules: { value: "规则", summary: "规则摘要" },
  };
  draft.step3Result = {
    memoryCandidates: [
      { id: "m1", display_title: "记忆", content: "内容", kind: "memory", tags: ["标签"], confidence: 0.9 },
    ],
    seedTagsInitial: ["标签"],
    profileHash: "profile",
  };
  draft.step3 = {
    selectedMemoryIds: ["m1"],
    seedTags: ["标签"],
    generateAvatar: false,
    allowIntimateRelationship,
    selectedStickerUrls: ["/uploads/roles/workshop-reference-two.webp"],
  };
  return draft;
}

test("intimate relationship defaults are ordinary-user safe", () => {
  assert.equal(DEFAULT_ALLOW_INTIMATE_RELATIONSHIP, false);
});

test("fresh and legacy drafts default intimate relationship switch off without changing stage", () => {
  const fresh = createFreshDraft();
  assert.equal(fresh.step3.allowIntimateRelationship, false);

  const storage = new MemStorage();
  const legacy = createFreshDraft();
  legacy.stage = 3;
  delete legacy.step3.allowIntimateRelationship;
  storage.setItem(storageKey(ACCOUNT_SCOPE), JSON.stringify(legacy));

  const loaded = loadDraft(storage, ACCOUNT_SCOPE);
  assert.ok(loaded);
  assert.equal(loaded.stage, 3);
  assert.equal(loaded.step3.allowIntimateRelationship, false);
});

test("workshop create payload sends allow_intimate_relationship when enabled", () => {
  const payload = buildWorkshopCreatePayload(completeDraft(true));
  assert.ok(payload);
  assert.equal(payload.allow_intimate_relationship, true);
  assert.equal(payload.relationship_track, "companion");
  assert.equal(payload.selected_memories.length, 1);
});

test("workshop create payload sends allow_intimate_relationship false by default", () => {
  const payload = buildWorkshopCreatePayload(completeDraft());
  assert.ok(payload);
  assert.equal(payload.allow_intimate_relationship, false);
  assert.equal(payload.relationship_track, "companion");
});

test("workshop create sends only selected IDs from the current account sticker library", () => {
  const payload = buildWorkshopCreatePayload(completeDraft(), [
    { url: "/uploads/roles/workshop-reference-one.webp", accountStickerId: 41 },
    { url: "/uploads/roles/workshop-reference-two.webp", accountStickerId: 42 },
  ]);
  assert.ok(payload);
  assert.deepEqual(payload.user_sticker_ids, [42]);
});
