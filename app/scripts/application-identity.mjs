import { loadPublicBrand } from "../../frontend/scripts/public-brand.mjs";

export const applicationIdentifier = loadPublicBrand().desktop_identifier;
export const androidPackagePath = applicationIdentifier.replaceAll(".", "/");
