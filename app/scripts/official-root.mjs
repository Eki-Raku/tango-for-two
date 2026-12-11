import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readConfigValue } from "../../frontend/scripts/frontend-backend-config.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const domain = /^(?=.{1,238}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;

export function officialRoot({ required = true } = {}) {
  const host = process.env.T2_OFFICIAL_ROOT_DOMAIN || readConfigValue(resolve(project, ".env"), "T2_OFFICIAL_ROOT_DOMAIN");
  if (!host && !required) return "";
  if (!domain.test(host) || /\.(local|localhost|internal|trycloudflare\.com)$/.test(host)) {
    throw new Error("T2_OFFICIAL_ROOT_DOMAIN 必须为可持久使用的规范根域，不含协议、端口或路径");
  }
  return `https://${host}`;
}

export function officialOrigins(root) {
  const host = new URL(root).hostname;
  return [root, `https://www.${host}`, `https://*.svc.${host}`];
}
