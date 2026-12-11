export type FeatureAvailability = {
  voice: boolean;
  public_role_gallery: boolean;
  sticker_auto_acquisition: boolean;
  platform_model_details: boolean;
  browser_web_push: boolean;
};

export type FeatureAvailabilityEnvelope = {
  schema_version: number;
  features: Partial<FeatureAvailability>;
};

export const DEFAULT_FEATURE_AVAILABILITY: FeatureAvailability = Object.freeze({
  voice: false,
  public_role_gallery: false,
  sticker_auto_acquisition: false,
  platform_model_details: false,
  browser_web_push: false,
});

const FEATURE_KEYS = Object.keys(DEFAULT_FEATURE_AVAILABILITY) as Array<keyof FeatureAvailability>;

export function normalizeFeatureAvailability(payload: unknown): FeatureAvailability {
  if (!payload || typeof payload !== "object") return DEFAULT_FEATURE_AVAILABILITY;
  const features = (payload as { features?: unknown }).features;
  if (!features || typeof features !== "object") return DEFAULT_FEATURE_AVAILABILITY;
  for (const key of FEATURE_KEYS) {
    const value = (features as Record<string, unknown>)[key];
    if (value !== undefined && typeof value !== "boolean") {
      return DEFAULT_FEATURE_AVAILABILITY;
    }
  }
  return Object.freeze({
    ...DEFAULT_FEATURE_AVAILABILITY,
    ...Object.fromEntries(
      FEATURE_KEYS
        .filter((key) => typeof (features as Record<string, unknown>)[key] === "boolean")
        .map((key) => [key, (features as Record<string, boolean>)[key]]),
    ),
  }) as FeatureAvailability;
}
