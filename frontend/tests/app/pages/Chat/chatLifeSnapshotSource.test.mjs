import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const chatSource = readSourceFamily(
  new URL("../../../../app/pages/Chat/Chat.tsx", import.meta.url),
  "utf8",
);
const lifeRefreshSource = readFileSync(new URL("../../../../app/pages/Chat/useChatLifeSnapshot.ts", import.meta.url), "utf8");

const characterApiSource = readSourceFamily(
  new URL("../../../../app/lib/api/character.ts", import.meta.url),
  "utf8",
);

test("chat shows the role life projection without inventing a second client state", () => {
  assert.match(characterApiSource, /export type CompanionLifeSnapshot/);
  assert.match(characterApiSource, /lifeSnapshot\(characterId/);
  assert.match(characterApiSource, /\/life-snapshot/);
  assert.match(lifeRefreshSource, /characterApi\.lifeSnapshot/);
  assert.match(chatSource, /snapshot\.current_activity/);
  assert.match(chatSource, /<ChatLifeActivitySummary activity=\{snapshot\.life_activity\} isCurrent=\{status === "current"\}/);
  assert.match(chatSource, /当前状态待确认 · 显示上次近况/);
  assert.match(chatSource, /snapshot\.role_id === roleId/);
  assert.doesNotMatch(chatSource, /digital_life_state/i);
});
