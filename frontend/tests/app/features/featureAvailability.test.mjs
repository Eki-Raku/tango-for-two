import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_FEATURE_AVAILABILITY,
  normalizeFeatureAvailability,
} from "../../../app/features/feature-availability/featureAvailability.ts";

test("launch defaults fail closed for voice and future public capabilities", () => {
  assert.deepEqual(DEFAULT_FEATURE_AVAILABILITY, {
    voice: false,
    public_role_gallery: false,
    sticker_auto_acquisition: false,
    platform_model_details: false,
    browser_web_push: false,
  });
});

test("availability normalization accepts booleans and fails closed on malformed payloads", () => {
  assert.deepEqual(normalizeFeatureAvailability({
    schema_version: 1,
    features: { voice: true, byok_developer_mode: false },
  }), {
    ...DEFAULT_FEATURE_AVAILABILITY,
    voice: true,
  });
  assert.deepEqual(
    normalizeFeatureAvailability({ features: { voice: "true" } }),
    DEFAULT_FEATURE_AVAILABILITY,
  );
});
