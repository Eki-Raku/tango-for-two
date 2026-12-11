import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { readApiSource } from "../../helpers/apiSourceForTests.mjs";
import { readSourceFamily } from "../../helpers/readSourceFamily.mjs";


import {
  buildRelationshipEmotionScopeKey,
  createRelationshipEmotionRequestGate,
  selectRelationshipEmotionForScope,
} from "../../../app/lib/relationship-emotion-scope.ts";


const apiSource = readApiSource();
const chatSource = readSourceFamily(new URL("../../../app/pages/Chat/Chat.tsx", import.meta.url), "utf8");
const roleEditSource = readSourceFamily(new URL("../../../app/pages/RoleEdit/RoleEdit.tsx", import.meta.url), "utf8");
const rolesSource = readSourceFamily(new URL("../../../app/pages/Roles/Roles.tsx", import.meta.url), "utf8");


test("relationship aggregate has one typed frontend API over the compatible bond route", () => {
  assert.match(apiSource, /export type RelationshipAggregate\s*=\s*\{/);
  assert.match(apiSource, /fetchAggregate\(roleId: number, backendPath\?: string\)/);
  assert.match(apiSource, /`\/character\/\$\{roleId\}\/bond`/);
});


test("chat and role edit consume the same relationship aggregate API", () => {
  for (const source of [chatSource, roleEditSource]) {
    assert.match(source, /relationshipApi\.fetchAggregate/);
    assert.doesNotMatch(source, /characterApi\.getBond/);
    assert.match(source, /roleId/);
  }
  assert.match(chatSource, /selectRelationshipEmotionForScope\(options\.emotionState, options\.emotionScopeKey\)/);
  assert.match(roleEditSource, /finalAffectState\.key\s*===\s*relationshipRequestKey/);
  assert.doesNotMatch(roleEditSource, /\.relationshipState/);
  assert.doesNotMatch(rolesSource, /\.relationshipState/);
  assert.doesNotMatch(rolesSource, /relationshipApi\.fetchAggregate/);
});


test("chat relationship atmosphere is isolated by backend, account and role", () => {
  const scope = buildRelationshipEmotionScopeKey({
    remoteReady: true,
    backendPath: "https://backend-a.example",
    accountId: "account-a",
    roleId: 7,
  });
  const otherBackend = buildRelationshipEmotionScopeKey({
    remoteReady: true,
    backendPath: "https://backend-b.example",
    accountId: "account-a",
    roleId: 7,
  });
  const otherAccount = buildRelationshipEmotionScopeKey({
    remoteReady: true,
    backendPath: "https://backend-a.example",
    accountId: "account-b",
    roleId: 7,
  });
  const otherRole = buildRelationshipEmotionScopeKey({
    remoteReady: true,
    backendPath: "https://backend-a.example",
    accountId: "account-a",
    roleId: 8,
  });
  const warmState = { scopeKey: scope, valence: 0.9, trust: 0.2 };

  assert.notEqual(scope, otherBackend);
  assert.notEqual(scope, otherAccount);
  assert.notEqual(scope, otherRole);
  assert.deepEqual(selectRelationshipEmotionForScope(warmState, scope), warmState);
  assert.deepEqual(selectRelationshipEmotionForScope(warmState, otherBackend), {
    scopeKey: otherBackend,
    valence: 0,
    trust: 0.5,
  });
  assert.deepEqual(selectRelationshipEmotionForScope(warmState, otherAccount), {
    scopeKey: otherAccount,
    valence: 0,
    trust: 0.5,
  });
  assert.equal(buildRelationshipEmotionScopeKey({
    remoteReady: false,
    backendPath: "https://backend-a.example",
    accountId: "account-a",
    roleId: 7,
  }), "");
  assert.match(chatSource, /remoteReady:\s*config\.remoteReady/);
  assert.match(chatSource, /accountId:\s*user\?\.user_id/);
});


test("chat ignores an older relationship request that finishes after a newer request", async () => {
  const gate = createRelationshipEmotionRequestGate();
  const applied = [];
  let releaseOlder;
  let releaseNewer;
  const olderDone = new Promise((resolve) => { releaseOlder = resolve; });
  const newerDone = new Promise((resolve) => { releaseNewer = resolve; });

  const run = async (label, done) => {
    const requestId = gate.begin();
    await done;
    if (gate.isLatest(requestId)) applied.push(label);
  };
  const older = run("older", olderDone);
  const newer = run("newer", newerDone);
  releaseNewer();
  await newer;
  releaseOlder();
  await older;

  assert.deepEqual(applied, ["newer"]);
  assert.match(chatSource, /const requestGate = createRelationshipEmotionRequestGate\(\)/);
  assert.match(chatSource, /!requestGate\.isLatest\(requestId\)/);
});


test("chat ignores an older relationship failure that arrives after newer success", async () => {
  const gate = createRelationshipEmotionRequestGate();
  const applied = [];
  let rejectOlder;
  let releaseNewer;
  const olderDone = new Promise((_, reject) => { rejectOlder = reject; });
  const newerDone = new Promise((resolve) => { releaseNewer = resolve; });

  const run = async (label, done) => {
    const requestId = gate.begin();
    try {
      await done;
      if (gate.isLatest(requestId)) applied.push(label);
    } catch {
      if (gate.isLatest(requestId)) applied.push(`${label}:fallback`);
    }
  };
  const older = run("older", olderDone);
  const newer = run("newer", newerDone);
  releaseNewer();
  await newer;
  rejectOlder(new Error("older request failed"));
  await older;

  assert.deepEqual(applied, ["newer"]);
  assert.match(chatSource, /!cancelled && requestGate\.isLatest\(requestId\)/);
});


test("role edit never presents a base point or previous-role policy as current authority", () => {
  assert.match(roleEditSource, /relationshipView\.key\s*===\s*relationshipRequestKey/);
  assert.match(roleEditSource, /当前关系状态暂不可用/);
  assert.doesNotMatch(roleEditSource, /activeFinalAffectState\s*\|\|\s*undefined/);
  assert.match(roleEditSource, /!activeRelationshipView/);
  assert.match(roleEditSource, /loadedCurrentRole\?\.role_id\s*===\s*routeRoleId/);
});
