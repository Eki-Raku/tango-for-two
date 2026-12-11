import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";


const loginSource = readSourceFamily(new URL("../../../../app/pages/Login/Login.tsx", import.meta.url), "utf8");
const registerSource = readSourceFamily(new URL("../../../../app/pages/Register/Register.tsx", import.meta.url), "utf8");
const sharedAuthPageUrl = new URL("../../../../app/features/auth/OpeningEnvelope.tsx", import.meta.url);
const sharedAuthPageSource = existsSync(sharedAuthPageUrl) ? readSourceFamily(sharedAuthPageUrl, "utf8") : "";
const authTokensSource = readSourceFamily(new URL("../../../../app/lib/auth-tokens.ts", import.meta.url), "utf8");
const authStoreSource = readSourceFamily(new URL("../../../../app/stores/authStore.ts", import.meta.url), "utf8");
const mainLayoutSource = readSourceFamily(new URL("../../../../app/components/layout/MainLayout.tsx", import.meta.url), "utf8");
const routerConfig = readSourceFamily(new URL("../../../../react-router.config.ts", import.meta.url), "utf8");

test("login page is a real verification-code page using Game primitives", () => {
  assert.match(loginSource, /function\s+LoginPage/);
  assert.doesNotMatch(loginSource, /return\s+null/);
  assert.match(loginSource, /OpeningEnvelope/);
  assert.match(sharedAuthPageSource, /T2Button/);
  assert.match(sharedAuthPageSource, /T2Input/);
  assert.match(sharedAuthPageSource, /T2OtpInput/);
  assert.match(sharedAuthPageSource, /T2Checkbox/);
  assert.match(sharedAuthPageSource, /T2Toast/);
  assert.match(sharedAuthPageSource, /sendCode/);
  assert.match(sharedAuthPageSource, /login/);
  assert.match(sharedAuthPageSource, /rememberDevice/);
  assert.match(sharedAuthPageSource, /getDeviceContext/);
  assert.match(sharedAuthPageSource, /remember_device/);
  assert.match(sharedAuthPageSource, /手机号注册即将开放，请先用邮箱/);
  assert.match(
    sharedAuthPageSource,
    /onComplete=\{\(completedCode\)\s*=>\s*\{[\s\S]*?void performSubmit\(completedCode\)/,
  );
  assert.match(sharedAuthPageSource, /async function performSubmit\(completedCode\?: string\)/);
  assert.match(
    sharedAuthPageSource,
    /const submissionCode = \(completedCode \?\? code\)\.trim\(\)/,
  );
  assert.match(sharedAuthPageSource, /submitInFlightRef\.current/);
  assert.match(sharedAuthPageSource, /重新发送验证码/);
});

test("register route and page exist for verification-code signup", () => {
  const routesSource = readSourceFamily(new URL("../../../../app/routes.ts", import.meta.url), "utf8");
  assert.match(routesSource, /route\("login",\s*"pages\/Login\/Login\.tsx"\)/);
  assert.match(routesSource, /route\("register",\s*"pages\/Register\/Register\.tsx"\)/);
  assert.match(registerSource, /function\s+RegisterPage/);
  assert.match(registerSource, /OpeningEnvelope/);
  assert.match(sharedAuthPageSource, /T2Button/);
  assert.match(sharedAuthPageSource, /T2Input/);
  assert.match(sharedAuthPageSource, /register/);
  assert.doesNotMatch(registerSource, /<button[\s>]/);
  assert.doesNotMatch(registerSource, /<input[\s>]/);
});

test("login and register share the verification-code page component", () => {
  assert.ok(existsSync(sharedAuthPageUrl), "OpeningEnvelope should own the shared login/register form");
  assert.match(loginSource, /<OpeningEnvelope\s+initialFace="back"\s*\/>/);
  assert.match(registerSource, /<OpeningEnvelope\s+initialFace="back"\s+initialIntent="register"\s*\/>/);
  assert.doesNotMatch(loginSource, /const\s+\[channel,\s*setChannel\]/);
  assert.doesNotMatch(registerSource, /const\s+\[channel,\s*setChannel\]/);
  assert.doesNotMatch(loginSource, /channelOptions/);
  assert.doesNotMatch(registerSource, /channelOptions/);
});

test("auth store owns token hydration, silent login and passwordless auth actions", () => {
  assert.match(authTokensSource, /t2_auth_session_v2/);
  assert.match(authStoreSource, /sendCode/);
  assert.match(authStoreSource, /silentLogin/);
  assert.match(authStoreSource, /register/);
  assert.match(authStoreSource, /login/);
  assert.match(authStoreSource, /logout/);
  assert.match(authStoreSource, /hydrate/);
  assert.match(authStoreSource, /getTrustedCredential/);
  assert.match(authStoreSource, /setTrustedCredential/);
  assert.match(authStoreSource, /clearTrustedCredential/);
  assert.match(authStoreSource, /AUTH_TOKEN_CHANGED_EVENT/);
  assert.match(authStoreSource, /AUTH_SESSION_EXPIRED_EVENT/);
  assert.match(authStoreSource, /"unavailable"/);
  assert.match(authStoreSource, /setState/);
});

test("web and desktop share the same authenticated route gate", () => {
  assert.match(mainLayoutSource, /useAuthStore/);
  assert.match(mainLayoutSource, /navigateRef\.current\("\/login"/);
  assert.match(mainLayoutSource, /authHydrated/);
  assert.match(mainLayoutSource, /authStatus\s*!==\s*"anonymous"/);
  assert.match(authStoreSource, /authApi\.profile\((?:resolved)?BackendPath\)/);
  assert.match(authStoreSource, /get\(\)\.silentLogin\(\)/);
  assert.match(mainLayoutSource, /state:\s*\{\s*from\b/);
  assert.match(sharedAuthPageSource, /useLocation/);
  assert.match(sharedAuthPageSource, /requestedPath/);
  assert.match(mainLayoutSource, /authStatus\s*===\s*"unavailable"/);
  for (const source of [loginSource, registerSource, mainLayoutSource, authStoreSource]) {
    assert.doesNotMatch(source, /isDesktopRuntime/);
  }
});

test("react router is configured for static SPA output", () => {
  assert.match(routerConfig, /ssr:\s*false/);
});
