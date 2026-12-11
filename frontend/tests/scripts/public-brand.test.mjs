import assert from "node:assert/strict";
import test from "node:test";

import { loadPublicBrand, validatePublicBrand } from "../../scripts/public-brand.mjs";
import { createBrandedTauriConfig } from "../../../app/scripts/prepare-public-brand.mjs";
import {
  findHardcodedInternalBrand,
  findHardcodedPublicAssets,
} from "../../scripts/validate-public-brand.mjs";

test("Tango for Two identity is shared by development and production manifests", () => {
  const manifest = loadPublicBrand();
  assert.equal(validatePublicBrand(manifest, { production: false }).public_name, "Tango for Two");
  assert.equal(validatePublicBrand(manifest, { production: true }).public_name, "Tango for Two");
  assert.equal(manifest.desktop_product_name, "Tango for Two");
  assert.equal(manifest.payment_product_prefix, "T2");
});
test("missing public brand fields fail in every environment", () => {
  assert.throws(
    () => validatePublicBrand({ public_name: "New Name" }),
    /public brand manifest is missing/,
  );
});

test("Tauri overlay derives public product identity and window title from the manifest", () => {
  const brand = validatePublicBrand({
    ...loadPublicBrand(),
    public_name: "Continuum",
    desktop_product_name: "Continuum",
    desktop_identifier: "com.example.continuum",
  }, { production: true });
  const base = {
    productName: "Internal",
    identifier: "com.internal.app",
    app: { windows: [{ label: "main", title: "Internal", width: 1200 }] },
  };
  const result = createBrandedTauriConfig(base, brand);
  assert.equal(result.productName, "Continuum");
  assert.equal(result.identifier, "com.example.continuum");
  assert.deepEqual(result.app.windows[0], {
    label: "main",
    title: "Continuum",
    width: 1200,
  });
});

test("public static assets do not expose the internal engineering name", () => {
  assert.deepEqual(findHardcodedInternalBrand(), []);
  assert.deepEqual(findHardcodedPublicAssets(), []);
});
