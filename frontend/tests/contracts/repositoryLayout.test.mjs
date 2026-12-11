import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const frontendRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function collectFiles(root) {
  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) files.push(...collectFiles(path));
    else files.push(path);
  }
  return files;
}

test("frontend tests live outside the production app and script trees", () => {
  const misplaced = [
    ...collectFiles(join(frontendRoot, "app")),
    ...collectFiles(join(frontendRoot, "scripts")),
  ]
    .filter(
      (path) =>
        path.endsWith(".test.mjs") || path.endsWith("SourceForTests.mjs"),
    )
    .map((path) => relative(frontendRoot, path))
    .sort();

  assert.deepEqual(misplaced, []);
});

test("every route page owns an explicit page directory", () => {
  const loosePageSources = readdirSync(join(frontendRoot, "app", "pages"), {
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();

  assert.deepEqual(loosePageSources, []);
});
