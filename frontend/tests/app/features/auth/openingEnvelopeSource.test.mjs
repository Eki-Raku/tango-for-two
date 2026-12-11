import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/** 读取 features/auth 下的源码文本。 */
const read = (name) => readFileSync(new URL(`../../../../app/features/auth/${name}`, import.meta.url), "utf8");

const envelopeSource = read("OpeningEnvelope.tsx");
const formSource = read("UnifiedAuthForm.tsx");
const flowSource = read("useUnifiedAuthFlow.ts");

test("已登录拆信直接进联络，未登录翻到背面", () => {
  const openSource = envelopeSource.match(/const openEnvelope = useCallback\([\s\S]*?\n {2}\}, \[/)?.[0] || "";
  assert.match(openSource, /if \(!authHydrated\)[\s\S]*setPendingOpen\(true\)/);
  assert.match(openSource, /if \(isAuthenticated\) cutTo\("\/chat"\);\s*else changeFace\("back"\)/);
  assert.match(envelopeSource, /data-face=\{face\}/);
  assert.match(envelopeSource, /inert=\{face !== "front"\}/);
  assert.match(envelopeSource, /inert=\{face !== "back"\}/);
  assert.match(envelopeSource, /event\.key === "Escape" && !event\.defaultPrevented\) \{ event\.preventDefault\(\); closeEnvelope\(\); \}/);
});

test("背面朝上时确认登录后只跳一次到 state.from", () => {
  assert.match(envelopeSource, /face === "back" && authHydrated && isAuthenticated/);
  assert.match(envelopeSource, /navigate\(requestedPath, \{ replace: true \}\)/);
  assert.match(flowSource, /from !== "\/login"[\s\S]*from !== "\/register"/);
  assert.match(flowSource, /!from\.startsWith\("\/\/"\)/);
});

test("表单按当前用途发码，旧服务返回 AUTH-1011 时保留注册回退", () => {
  assert.match(flowSource, /requestCode\(intent, request\)/);
  assert.match(flowSource, /if \(!requestIsCurrent\(request\)\) return;[\s\S]*if \(loginOnly \|\| intent !== "login" \|\| !\(isApiError\(error\) && error\.errorCode === "AUTH-1011"\)\) throw error;\s*await requestCode\("register", request\)/);
  assert.match(flowSource, /intent === "register"[\s\S]*await register\(/);
  assert.match(formSource, /intent === "register" && \([\s\S]*placeholder="可不填"/);
  assert.match(formSource, /<T2Checkbox\s+checked=\{flow.rememberDevice\}\s+onCheckedChange=\{flow.setRememberDevice\}\s+aria-label="记住此设备"/);
  assert.match(formSource, /\{ channel: "email"[\s\S]*\{ channel: "sms"/);
  assert.match(formSource, /aria-pressed=\{selected\}/);
});
