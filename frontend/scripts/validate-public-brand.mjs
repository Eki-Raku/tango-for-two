import { readFileSync, readdirSync } from "node:fs";
import { extname, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { loadPublicBrand, repositoryRoot, validatePublicBrand } from "./public-brand.mjs";

export const USER_VISIBLE_BRAND_SOURCES = Object.freeze([
  "frontend/app/root.tsx",
  "frontend/app/features/auth/OpeningEnvelope.tsx",
  "frontend/app/components/loading/AppSplashScreen.tsx",
  "frontend/app/components/branding/T2Mark.tsx",
  "frontend/app/realtime/AccountRealtimeProvider.tsx",
  "app/src-tauri/src/lib.rs",
]);

const PUBLIC_TEXT_SUFFIXES = new Set([".html", ".js", ".json", ".svg", ".webmanifest"]);

function publicTextAssets(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = resolve(directory, entry.name);
    if (entry.isDirectory()) return publicTextAssets(target);
    if (!entry.isFile() || !PUBLIC_TEXT_SUFFIXES.has(extname(entry.name).toLowerCase())) return [];
    return [target];
  });
}

export function findHardcodedPublicAssets(root = repositoryRoot) {
  const publicRoot = resolve(root, "frontend/public");
  return publicTextAssets(publicRoot)
    .filter((path) => {
      const source = readFileSync(path, "utf8");
      return /aria-label=["']Game["']/.test(source)
        || /<title>\s*Game(?:\s*[·<])/.test(source)
        || /showNotification\(\s*["']Game(?:\s|["'])/.test(source)
        || />\s*GAME\s*</.test(source);
    })
    .map((path) => relative(root, path));
}

export function findHardcodedInternalBrand(root = repositoryRoot) {
  const sourceMatches = USER_VISIBLE_BRAND_SOURCES.filter((relativePath) => {
    const source = readFileSync(resolve(root, relativePath), "utf8");
    return /["']Game["']/.test(source) || />\s*GAME\s*</.test(source);
  });
  return [...sourceMatches, ...findHardcodedPublicAssets(root)];
}
export function validateProductionBrand(root = repositoryRoot) {
  const brand = validatePublicBrand(loadPublicBrand(), { production: true });
  const hardcoded = findHardcodedInternalBrand(root);
  if (hardcoded.length) {
    throw new Error(`user-visible Game literals remain: ${hardcoded.join(", ")}`);
  }
  return brand;
}

const entryUrl = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (import.meta.url === entryUrl) {
  try {
    const production = String(process.argv[2] || "production").toLowerCase() === "production";
    const brand = production
      ? validateProductionBrand()
      : validatePublicBrand(loadPublicBrand(), { production: false });
    console.info(`[public-brand] validated ${brand.public_name} (${production ? "production" : "development"})`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
