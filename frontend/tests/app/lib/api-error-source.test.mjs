import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { readSourceFamily } from "../../helpers/readSourceFamily.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(__dirname, "../../../app");

const userFacingFiles = [
  "pages/Login/Login.tsx",
  "pages/Profile/Profile.tsx",
  "pages/Settings/Settings.tsx",
  "stores/chatStore.ts",
  "stores/diaryStore.ts",
  "stores/memoryStore.ts",
  "stores/roleStore.ts",
];

test("user-facing API catch sites resolve errors through errorUserMessage", () => {
  const directMessagePattern =
    /\b(?:err|error)\s+instanceof\s+Error\s+\?\s+(?:err|error)\.message\s+:/;
  const offenders = userFacingFiles
    .filter((relativePath) => directMessagePattern.test(readSourceFamily(resolve(appRoot, relativePath), "utf8")));

  assert.deepEqual(offenders, []);
});
