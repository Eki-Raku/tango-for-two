import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const accessSource = readSourceFamily(
  new URL("../../../../app/features/auth/OpeningEnvelope.tsx", import.meta.url),
  "utf8",
);
const authApiSource = readSourceFamily(
  new URL("../../../../app/lib/api/auth.ts", import.meta.url),
  "utf8",
);
const authStoreSource = readSourceFamily(
  new URL("../../../../app/stores/authStore.ts", import.meta.url),
  "utf8",
);

test("personal registration has no beta or onboarding gates", () => {
  for (const source of [accessSource, authApiSource, authStoreSource]) {
    assert.doesNotMatch(source, /inviteCode|invite_code|BetaWaitlist|waitlist|onboarding_status/);
  }
  assert.match(accessSource, /navigate\(requestedPath/);
});
