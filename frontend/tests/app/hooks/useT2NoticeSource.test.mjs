import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/** 读取 app 下的源码文本。 */
const read = (path) => readFileSync(new URL(`../../../app/${path}`, import.meta.url), "utf8");

test("useT2Notice 把文案和语气放在一起，并提供 showError", () => {
  const source = read("hooks/useT2Notice.ts");
  assert.match(source, /export function useT2Notice\(/);
  assert.match(source, /tone: "error"/);
  assert.match(source, /showError/);
});

test("已迁移的页面把错误提示交给 T2Toast 的 error 语气", () => {
  const sources = {
    "features/auth/UnifiedAuthForm.tsx": read("features/auth/UnifiedAuthForm.tsx") + read("features/auth/useUnifiedAuthFlow.ts"),
    "pages/Tasks/Tasks.tsx": read("pages/Tasks/Tasks.tsx"),
  };
  for (const [path, source] of Object.entries(sources)) {
    assert.match(source, /useT2Notice\(\)/, path);
    assert.match(source, /tone=\{notice\.tone\}/, path);
    assert.doesNotMatch(source, /setNotice\(errorUserMessage/, `${path} 的错误不能走普通提示`);
  }
  assert.match(read("features/role-workshop/WorkshopShell.tsx"), /tone="error"/);
});
