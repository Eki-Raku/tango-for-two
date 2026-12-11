import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";


const avatarSource = readFileSync(new URL("../../../../app/components/ui/avatar.tsx", import.meta.url), "utf8");


test("avatar fallback waits for locally cached images before appearing", () => {
  assert.match(avatarSource, /delayMs\s*=\s*180/);
  assert.match(avatarSource, /delayMs=\{delayMs\}/);
});
