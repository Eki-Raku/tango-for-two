export const FRONTEND_BACKEND_ENV_KEY: "VITE_T2_BACKEND_URL";
export const FRONTEND_BACKEND_CONFIG_FILE: ".env.local";
export const defaultFrontendRoot: string;

export function resolveFrontendBackendUrl(options?: {
  env?: Record<string, string | undefined>;
  frontendRoot?: string;
}): string;
