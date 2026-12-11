import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["build", "node_modules"].includes(entry.name)) return [];
      return sourceFiles(full);
    }
    if (!/\.(ts|tsx|js|mjs)$/.test(entry.name)) return [];
    if (entry.name === "noAuthSource.test.mjs") return [];
    return [full];
  });
}

test("frontend source has no local identity override line", () => {
  const blocked = [
    "user-config",
    "X-User-Id",
  ];
  const offenders = sourceFiles(appRoot)
    .map((file) => {
      const text = readFileSync(file, "utf8");
      const hits = blocked.filter((needle) => text.includes(needle));
      return hits.length ? [relative(appRoot, file), hits] : null;
    })
    .filter(Boolean);

  assert.deepEqual(offenders, []);
});
