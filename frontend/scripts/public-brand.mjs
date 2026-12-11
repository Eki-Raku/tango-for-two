import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
export const repositoryRoot = resolve(scriptDirectory, "../..");
export const publicBrandManifestPath = resolve(repositoryRoot, "config/public-brand.json");

export const REQUIRED_PUBLIC_BRAND_FIELDS = Object.freeze([
  "public_name",
  "short_name",
  "tagline",
  "legal_display_name",
  "support_email",
  "logo_path",
  "favicon_path",
  "og_image_path",
  "desktop_product_name",
  "desktop_identifier",
  "payment_product_prefix",
  "email_sender_name",
]);

export function loadPublicBrand(path = publicBrandManifestPath) {
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("public brand manifest must be a JSON object");
  }
  return parsed;
}
export function validatePublicBrand(brand, { production = false } = {}) {
  const missing = REQUIRED_PUBLIC_BRAND_FIELDS.filter((field) => (
    typeof brand?.[field] !== "string" || brand[field].trim().length === 0
  ));
  if (missing.length) {
    throw new Error(`public brand manifest is missing: ${missing.join(", ")}`);
  }
  if (production && String(brand.public_name).trim().toLowerCase() === "game") {
    throw new Error("production public_name must not use the internal Game engineering name");
  }
  if (production && String(brand.desktop_product_name).trim().toLowerCase() === "game") {
    throw new Error("production desktop_product_name must not use the internal Game engineering name");
  }
  return Object.freeze(Object.fromEntries(
    REQUIRED_PUBLIC_BRAND_FIELDS.map((field) => [field, brand[field].trim()]),
  ));
}
