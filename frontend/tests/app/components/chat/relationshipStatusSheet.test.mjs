import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const sheetSource = readSourceFamily(new URL("../../../../app/components/chat/RelationshipStatusSheet.tsx", import.meta.url), "utf8");
const chatSource = readSourceFamily(new URL("../../../../app/pages/Chat/Chat.tsx", import.meta.url), "utf8");

test("a newly created relationship starts on day one in the simulated clock domain", async () => {
  const { daysSinceFirstMet } = await import("../../../../app/components/chat/RelationshipStatusSheet.tsx");
  const { syncBusinessClock } = await import("../../../../app/lib/business-clock.ts");
  const realNow = Date.parse("2026-10-10T12:00:00Z");
  const simulatedNow = Date.parse("2026-10-19T12:00:00Z");
  const original = Date.now;
  const originalWindow = globalThis.window, originalStorage = globalThis.localStorage;
  globalThis.window = new EventTarget();
  const values = new Map();
  globalThis.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const { setStoredAuthTokens } = await import("../../../../app/lib/auth-tokens.ts");
  setStoredAuthTokens({accessToken:"synthetic",refreshToken:"synthetic-refresh",sessionId:"relationship-clock"}, "https://synthetic.invalid");
  Date.now = () => realNow;
  try {
    syncBusinessClock(new Response(null, { headers: { "X-T2-Simulation-Time": String(simulatedNow / 1000) } }));
    assert.equal(daysSinceFirstMet(simulatedNow / 1000) + 1, 1);
    assert.equal(daysSinceFirstMet(simulatedNow) + 1, 1);
    assert.equal(daysSinceFirstMet((simulatedNow - 86400000) / 1000) + 1, 2);
    assert.equal(daysSinceFirstMet(null), null);
    syncBusinessClock(new Response(null));
    assert.equal(daysSinceFirstMet(realNow / 1000) + 1, 1);
  } finally {
    Date.now = original;
    syncBusinessClock(new Response(null));
    if (originalWindow === undefined) delete globalThis.window; else globalThis.window = originalWindow;
    if (originalStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = originalStorage;
  }
});

test("relationship status sheet is mounted beside continuity in chat", () => {
  assert.match(chatSource, /RelationshipStatusSheet/);
  assert.match(chatSource, /<RelationshipStatusSheet/);
  assert.match(chatSource, /roleName=\{roleDisplayName\}/);
});

test("status trigger keeps public state behind an explicit action", () => {
  assert.match(sheetSource, /aria-label="打开关系状态"/);
  assert.match(sheetSource, /relationshipApi\.fetchAggregate/);
  assert.doesNotMatch(sheetSource, /enableIntimacy|method:\s*"POST"|method:\s*"PUT"|method:\s*"DELETE"/);
});

test("missing and unknown relationship stages never invent an acquaintance", async () => {
  const { relationshipStageLabel } = await import("../../../../app/components/chat/RelationshipStatusSheet.tsx");
  assert.equal(relationshipStageLabel("stranger"), "陌生");
  assert.equal(relationshipStageLabel("acquaintance"), "相识");
  assert.equal(relationshipStageLabel("familiar"), "熟悉");
  assert.equal(relationshipStageLabel("trusted"), "信任");
  assert.equal(relationshipStageLabel("close"), "亲近");
  assert.equal(relationshipStageLabel("bonded"), "羁绊");
  assert.equal(relationshipStageLabel("unknown-stage"), "阶段未知");
  assert.equal(relationshipStageLabel(undefined), "阶段未知");
});

test("closed status sheet does not expose relationship state", async () => {
  const { RelationshipStatusSheet } = await import("../../../../app/components/chat/RelationshipStatusSheet.tsx");
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(RelationshipStatusSheet, {
    enabled: true, roleId: 901, roleName: "合成角色", backendPath: "http://127.0.0.1/synthetic",
  })));
  assert.match(html, /aria-label="打开关系状态"/);
  assert.doesNotMatch(html, /尚未读取|当前阶段|关系指标/);
  assert.doesNotMatch(html, /相识中|当前阶段陌生|当前阶段相识/);
});

test("sheet loads proactive status independently and exposes the reversible pause action only through its owner", () => {
  assert.match(sheetSource, /proactiveApi\.fetchPreferences/);
  assert.match(sheetSource, /<PauseProactiveLifecycleAction/);
  assert.match(sheetSource, /proactiveEnabled=\{proactiveEnabled\}/);
  assert.match(sheetSource, /setProactiveEnabled\(false\)/);
});

test("sheet describes feelings in words and never shows raw affect numbers", () => {
  assert.match(sheetSource, /describeRelationshipFeelings\(aggregate\)/);
  assert.doesNotMatch(sheetSource, /EmotionRadar|RELATIONSHIP_DIMENSIONS|toFixed|关系指标/);
  assert.match(sheetSource, /total_messages/);
  assert.match(sheetSource, /first_met_at/);
  assert.match(sheetSource, /相伴/);
  assert.match(sheetSource, /relationshipPreferencesPath\(roleId\)/);
});

test("the mobile scroll region is keyboard focusable and named", () => {
  assert.match(sheetSource, /overflow-y-auto[\s\S]*tabIndex=\{0\}[\s\S]*aria-label="关系状态详情"/);
});
