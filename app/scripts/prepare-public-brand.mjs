import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { loadPublicBrand, validatePublicBrand } from "../../frontend/scripts/public-brand.mjs";

import { officialOrigins, officialRoot } from "./official-root.mjs";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(scriptDirectory, "..");

export function createBrandedTauriConfig(baseConfig, brand, backendOrigin) {
  const next = structuredClone(baseConfig);
  next.productName = brand.desktop_product_name;
  next.identifier = brand.desktop_identifier;
  next.app = { ...(next.app || {}) };
  next.app.windows = (next.app.windows || []).map((window) => (
    window.label === "main" ? { ...window, title: brand.public_name } : window
  ));
  if (backendOrigin) {
    next.app.security.csp = next.app.security.csp.replace(
      /(^|; )(connect-src|img-src|media-src) ([^;]+)/g,
      (_, boundary, directive, sources) => `${boundary}${directive} ${sources} ${officialOrigins(backendOrigin).join(" ")}`,
    );
  }
  return next;
}
export function configureWindowsUpdater(config, env) {
  const publicKey = env.T2_UPDATE_PUBLIC_KEY;
  if (publicKey === undefined) return;
  if (!publicKey.trim() || /[\r\n]/.test(publicKey.trim())) {
    throw new Error("Windows 更新构建需要有效的更新签名公钥");
  }
  config.bundle.createUpdaterArtifacts = true;
  config.plugins.updater.pubkey = publicKey.trim();
}

export function preparePublicBrand({ production = true, windowsDesktop = false } = {}) {
  const brand = validatePublicBrand(loadPublicBrand(), { production });
  const sourcePath = resolve(appRoot, "src-tauri/tauri.conf.json");
  const outputPath = resolve(appRoot, "src-tauri/tauri.brand.conf.json");
  const baseConfig = JSON.parse(readFileSync(sourcePath, "utf8"));
  const backendUrl = production ? officialRoot() : null;
  const brandedConfig = createBrandedTauriConfig(baseConfig, brand, backendUrl ? new URL(backendUrl).origin : null);
  if (windowsDesktop) configureWindowsUpdater(brandedConfig, process.env);
  const manifestPath = resolve(appRoot, "src-tauri/Cargo.toml");
  const metadata = JSON.parse(execFileSync("cargo", [
    "metadata", "--locked", "--no-deps", "--format-version", "1", "--manifest-path", manifestPath,
  ], { encoding: "utf8" }));
  const version = metadata.packages.find(({ name }) => name === "t2-desktop")?.version;
  if (!version) throw new Error("t2-desktop package version is unavailable");
  // The Android CLI uses 1.0 when the Tauri version is omitted.
  brandedConfig.version = version;
  writeFileSync(outputPath, `${JSON.stringify(brandedConfig, null, 2)}\n`, "utf8");
  return outputPath;
}

const entryUrl = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (import.meta.url === entryUrl) {
  try {
    const production = String(process.argv[2] || "production").toLowerCase() === "production";
    const windowsDesktop = process.platform === "win32" && process.argv[3] === "desktop";
    console.info(`[public-brand] wrote ${preparePublicBrand({ production, windowsDesktop })}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
