import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { redSealStyle } from "../../../app/design-system/styles/registry.ts";

const frontendRoot = fileURLToPath(new URL("../../..", import.meta.url));
const publicDir = resolve(frontendRoot, "public");
const tokensSource = readFileSync(resolve(frontendRoot, "app/design-system/tokens/tokens.css"), "utf8");

function assertPublicAsset(urlPath) {
  const diskPath = resolve(publicDir, urlPath.slice(1));
  assert.ok(existsSync(diskPath), `missing ${diskPath}`);
}

test("Red Seal illustrations load from public assets in both colour modes", () => {
  for (const illustrations of Object.values(redSealStyle.illustrations)) {
    assertPublicAsset(illustrations.light);
    assertPublicAsset(illustrations.dark);
  }
});

test("root.tsx first-paint paper colors stay aligned with runtime theme and @t2/tokens", () => {
  const { id, paper } = redSealStyle;
  const rootSource = readFileSync(resolve(frontendRoot, "app/root.tsx"), "utf8");

  assert.match(rootSource, new RegExp(`data-style="${id}"`));
  assert.match(rootSource, /<meta name="color-scheme" content="light dark" \/>/);
  assert.ok(rootSource.includes(`'${paper.dark}':'${paper.light}'`), "first paint paper must match runtime");
  assert.ok(tokensSource.includes(`--t2-stone-50: ${paper.light};`), "light paper must match runtime");
  assert.ok(tokensSource.includes(`--t2-stone-925: ${paper.dark};`), "dark paper must match runtime");
});

test("the shipped CSS defines each Red Seal texture and hardware token using a public asset", () => {
  const assetDeclarations = tokensSource.matchAll(/(--t2-(?:tex|part)-[\w-]+):\s*url\("(\/skins\/red-seal\/[^"]+)"\);/g);
  const assets = new Map(Array.from(assetDeclarations, ([, name, path]) => [name, path]));
  for (const name of [
    "tex-paper", "tex-sleeve", "tex-vinyl", "tex-cassette-ruler",
    "part-vinyl-platter", "part-sleeve-jacket", "part-red-seal-wafer", "part-inner-sleeve-lip",
    "part-cassette-faceplate-light", "part-cassette-faceplate-dark", "part-cassette-reel",
  ]) {
    const path = assets.get(`--t2-${name}`);
    assert.ok(path, `missing public texture for ${name}`);
    assertPublicAsset(path);
  }
});
