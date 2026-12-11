import { isTauri } from "@tauri-apps/api/core";

/** Only native shells with the local-game capability can dispatch these commands. */
export function isNativeGame(): boolean {
  return typeof window !== "undefined" && typeof navigator !== "undefined" && isTauri()
    && (/Android|Macintosh|Windows NT/i.test(navigator.userAgent) || /Mac|Win/i.test(navigator.platform));
}
