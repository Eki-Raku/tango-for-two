export type PublicBrandManifest = Record<string, string> & {
  public_name: string;
  short_name: string;
  tagline: string;
};

export const repositoryRoot: string;
export const publicBrandManifestPath: string;
export const REQUIRED_PUBLIC_BRAND_FIELDS: readonly string[];

export function loadPublicBrand(path?: string): Record<string, unknown>;
export function validatePublicBrand(
  brand: Record<string, unknown>,
  options?: { production?: boolean },
): PublicBrandManifest;
