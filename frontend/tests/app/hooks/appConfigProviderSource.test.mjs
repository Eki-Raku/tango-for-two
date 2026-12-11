import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const appConfigSource = readFileSync(new URL("../../../app/hooks/useAppConfig.ts", import.meta.url), "utf8");
const mainLayoutSource = readFileSync(
  new URL("../../../app/components/layout/MainLayout.tsx", import.meta.url),
  "utf8",
);

test("runtime config is initialized once by the shared layout provider", () => {
  assert.match(appConfigSource, /createContext/);
  assert.match(appConfigSource, /export function AppConfigProvider/);
  assert.match(appConfigSource, /useContext\(AppConfigContext\)/);
  assert.match(mainLayoutSource, /<AppConfigProvider[^>]+sessionKey=/s);
  assert.match(mainLayoutSource, /function MainLayoutContent\(/);
});

test("remote runtime config hydration is scoped by authenticated account", () => {
  assert.match(appConfigSource, /sessionKey/);
  assert.match(appConfigSource, /getRemoteHydrationKey/);
  assert.match(appConfigSource, /runtime\.backendPath[\s\S]*sessionKey|sessionKey[\s\S]*runtime\.backendPath/);
  assert.doesNotMatch(appConfigSource, /const nextKey = runtime\.backendPath;/);
});

test("protected layout hydrates auth before mounting app config", () => {
  assert.match(mainLayoutSource, /function AuthenticatedAppShell/);
  assert.match(mainLayoutSource, /selectAuthUser/);
  assert.match(mainLayoutSource, /<AppConfigProvider[^>]+sessionKey=/s);
  assert.doesNotMatch(mainLayoutSource, /return\s*\(\s*<AppConfigProvider>\s*<MainLayoutContent/s);
});

test("runtime lifecycle emits stage probes without secret fields", () => {
  assert.match(appConfigSource, /\[t2-runtime\]/);
  assert.match(appConfigSource, /bootstrap\.start/);
  assert.match(appConfigSource, /bootstrap\.ready/);
  assert.doesNotMatch(appConfigSource, /accessToken|refreshToken|api_key/);
});

test("remote readiness is not reported after a failed account config request", () => {
  assert.match(appConfigSource, /runtimeResolved/);
  assert.match(appConfigSource, /accountConfigHydrated/);
  assert.match(appConfigSource, /backendReachable/);
  assert.doesNotMatch(appConfigSource, /finally\s*\{[\s\S]{0,300}setRemoteReady\(true\)/);
});

test("failed remote config hydration retries until recovery with a bounded long backoff", () => {
  assert.match(appConfigSource, /REMOTE_RETRY_DELAYS_MS/);
  assert.match(appConfigSource, /15_000/);
  assert.match(appConfigSource, /30_000/);
  assert.match(appConfigSource, /Math\.min\(/);
  assert.match(appConfigSource, /remoteRetryAttempt/);
  assert.match(appConfigSource, /window\.setTimeout/);
  assert.match(appConfigSource, /setRemoteRetryAttempt/);
  assert.match(appConfigSource, /window\.clearTimeout/);
  assert.match(appConfigSource, /window\.addEventListener\("online"/);
  assert.match(appConfigSource, /window\.addEventListener\("focus"/);
});

test("app config hydrates private presentation assets without persistence or stale fallback", () => {
  const runtimeSource = readFileSync(new URL("../../../app/lib/runtime-config.ts", import.meta.url), "utf8");

  assert.match(appConfigSource, /resolveScopedAssetUrl/);
  assert.match(appConfigSource, /clearPrivateAssetScope/);
  assert.match(appConfigSource, /AUTH_SESSION_CHANGED_EVENT/);
  assert.doesNotMatch(appConfigSource, /AUTH_TOKEN_CHANGED_EVENT/);
  assert.match(appConfigSource, /AbortController/);
  assert.match(appConfigSource, /remote\.avatar_url/);
  assert.match(appConfigSource, /remote\.chat_background_url/);
  assert.doesNotMatch(appConfigSource, /resolveAssetUrl\(remote\.(?:avatar_url|chat_background_url)/);
  assert.doesNotMatch(runtimeSource, /localStorage\.setItem\(AVATAR_URL_STORAGE_KEY/);
  assert.doesNotMatch(runtimeSource, /localStorage\.setItem\(CHAT_BACKGROUND_STORAGE_KEY/);
  assert.doesNotMatch(runtimeSource, /localStorage\.getItem\(AVATAR_URL_STORAGE_KEY/);
  assert.doesNotMatch(runtimeSource, /localStorage\.getItem\(CHAT_BACKGROUND_STORAGE_KEY/);
});

test("layout consumes scoped config avatar and chat background URLs", () => {
  assert.match(mainLayoutSource, /config\.chatBackgroundUrl/);
  assert.match(mainLayoutSource, /backgroundImage/);
  assert.match(mainLayoutSource, /location\.pathname === "\/"/);
});
