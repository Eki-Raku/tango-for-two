import { invoke, isTauri } from "@tauri-apps/api/core";
import { makeNetworkError } from "~/lib/api-error";

export async function officialRequestOrigin(scope: string, apiPath: string): Promise<string> {
  if (!isTauri()) return scope;
  const isDev = (import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV === true;
  if (
    isDev
    && typeof window !== "undefined"
    && window.location.protocol === "http:"
    && (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")
  ) {
    // tauri dev 的 WebView 源是 http://localhost:5173，生产后端 CORS 只放行 tauri://localhost；
    // 开发模式下走 Vite 同源 /api 代理直转远端后端，既免改生产 CORS 又能完整联调云端接口。
    return window.location.origin;
  }
  const [pathname] = apiPath.split(/[?#]/, 1);
  const service = /^\/api\/(events|notifications|push)(?:\/|$)/.test(pathname)
    ? "messages"
    : /^\/api\/model-gateway(?:\/|$)/.test(pathname)
      ? "gateway"
      : /^\/api\/(auth|access|account|my|personal-usage|features)(?:\/|$)/.test(pathname)
        ? "account" : "game";
  try {
    return await invoke<string>("native_official_origin", { service });
  } catch {
    throw makeNetworkError("暂时无法读取官方服务入口，请稍后重试。");
  }
}
