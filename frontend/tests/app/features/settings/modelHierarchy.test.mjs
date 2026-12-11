import assert from "node:assert/strict";
import test from "node:test";
import {
  MODEL_PURPOSES,
  READONLY_PLATFORM_PURPOSES,
  THINKING_CAPABLE_PURPOSES,
} from "../../../../app/lib/api/access.ts";
import {
  getPurposeChildren,
  isExplicitPlatformChild,
  isPersonalGroupCustomized,
  personalChildDiffersFromParent,
  summarizePlatformParent,
} from "../../../../app/features/settings/modelHierarchy.ts";

const chat = {
  purpose: "chat",
  model_name: "chat-default",
  thinking: true,
  pricing: { mode: "token", input_per_1m: "0.01", output_per_1m: "0.02" },
};
const vision = {
  purpose: "vision",
  model_name: "vision-override",
  thinking: false,
  pricing: { mode: "request", unit_rate: "7" },
};

test("the 15 model purposes define two hierarchies and three read-only platform purposes", () => {
  const purposes = MODEL_PURPOSES.map(({ value }) => value);
  assert.deepEqual(purposes, [
    "chat", "vision", "calendar", "schedule", "life", "diary", "contact", "workshop",
    "memory", "deep_recall", "intent", "image", "web_search", "rerank", "embedding",
  ]);
  assert.deepEqual(getPurposeChildren("chat").map(({ value }) => value), purposes.slice(1, 8));
  assert.deepEqual(getPurposeChildren("memory").map(({ value }) => value), ["deep_recall"]);
  assert.deepEqual(getPurposeChildren("intent"), []);
  assert.deepEqual(READONLY_PLATFORM_PURPOSES, ["web_search", "rerank", "embedding"]);
  assert.deepEqual(purposes.filter(purpose => READONLY_PLATFORM_PURPOSES.includes(purpose)), READONLY_PLATFORM_PURPOSES);
  assert.equal(purposes.filter(purpose => !READONLY_PLATFORM_PURPOSES.includes(purpose)).length, 12);
  assert.equal(THINKING_CAPABLE_PURPOSES.size, 11);
  assert.ok(THINKING_CAPABLE_PURPOSES.has("intent"));
});

test("a catalog parent keeps its own model and price when a child is separately configured", () => {
  const children = ["vision", "diary"];
  const inherited = summarizePlatformParent([chat], "chat", children);
  assert.equal(inherited.displayModel, "chat-default");
  assert.equal(inherited.displayPricingText, "输入 0.01 / 输出 0.02 Credits · 每 1M Tokens");
  assert.equal(inherited.customizedCount, 0);
  assert.equal(inherited.children[1].route.purpose, "diary");
  assert.equal(inherited.children[1].route.pricing, chat.pricing);

  const customized = summarizePlatformParent([chat, vision], "chat", children);
  assert.equal(customized.displayModel, "chat-default");
  assert.equal(customized.displayPricingText, inherited.displayPricingText);
  assert.equal(customized.customizedCount, 1);
  assert.equal(customized.totalChildren, 2);
  assert.equal(customized.children[0].route, vision);
  assert.equal(customized.children[0].pricingText, "每次 7 Credits");
  assert.equal(customized.children[1].inheritsParent, true);
  const withoutParent = summarizePlatformParent([vision], "chat", children);
  assert.equal(withoutParent.displayModel, "当前套餐未包含");
  assert.equal(withoutParent.displayPricingText, "暂未同步单价");
});

test("an explicitly configured child can retain the parent's model and rate", () => {
  const sameVision = { ...chat, purpose: "vision" };
  const routes = [chat, sameVision];
  assert.equal(isExplicitPlatformChild([chat], "vision"), false);
  assert.equal(isExplicitPlatformChild([chat, { ...sameVision, model_name: " " }], "vision"), false);
  assert.equal(isExplicitPlatformChild(routes, "vision"), true);
  const summary = summarizePlatformParent(routes, "chat", ["vision"]);
  assert.equal(summary.displayModel, chat.model_name);
  assert.equal(summary.children[0].explicit, true);
  assert.equal(summary.children[0].inheritsParent, false);
  assert.equal(summary.children[0].overridden, false);

  const thinkingOverride = summarizePlatformParent([chat, { ...sameVision, thinking: false }], "chat", ["vision"]);
  assert.equal(thinkingOverride.displayModel, chat.model_name);
  assert.equal(thinkingOverride.children[0].overridden, true);
});

test("an independent platform child keeps personal routes following the platform", () => {
  const parentSaved = { purpose: "chat", source: "platform" };
  const differs = childSaved => personalChildDiffersFromParent({
    parentSaved, childSaved, childPurpose: "vision", platformRoutes: [chat, vision],
  });
  for (const source of ["inherit", "platform", "custom"]) {
    const overridden = differs({ purpose: "vision", source, model_name: vision.model_name });
    assert.equal(overridden, source === "custom", source);
    assert.equal(isPersonalGroupCustomized(parentSaved, [overridden]), source === "custom", source);
  }
  assert.equal(isPersonalGroupCustomized({ ...parentSaved, source: "custom" }), true);
});

test("a paid fallback difference distinguishes otherwise identical personal routes", () => {
  const parentSaved = { purpose: "chat", source: "custom", connection_id: 1, model_name: "private", thinking: false };
  const child = { ...parentSaved, purpose: "vision" };
  const differs = childSaved => personalChildDiffersFromParent({
    parentSaved, childSaved, childPurpose: "vision", platformRoutes: [chat, vision],
  });
  assert.equal(differs(child), false);
  assert.equal(differs({ ...child, fallback_to_platform: false }), false);
  assert.equal(differs({ ...child, fallback_to_platform: true }), true);
  assert.equal(differs({ ...child, source: "inherit" }), false);
  assert.equal(differs({ ...child, source: "platform" }), true);
});
