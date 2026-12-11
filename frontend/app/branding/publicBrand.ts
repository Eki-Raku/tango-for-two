import publicBrandManifest from "../../../config/public-brand.json";

export type PublicBrand = {
  public_name: string;
  short_name: string;
  tagline: string;
  legal_display_name: string;
  support_email: string;
  logo_path: string;
  favicon_path: string;
  og_image_path: string;
  desktop_product_name: string;
  desktop_identifier: string;
  payment_product_prefix: string;
  email_sender_name: string;
};

declare const __GAME_PUBLIC_BRAND__: PublicBrand;

export const publicBrand: PublicBrand = typeof __GAME_PUBLIC_BRAND__ !== "undefined"
  ? __GAME_PUBLIC_BRAND__
  : publicBrandManifest;
