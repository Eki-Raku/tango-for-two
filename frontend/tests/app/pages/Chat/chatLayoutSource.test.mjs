import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import test from "node:test";
import { readAppCssSource } from "../../../helpers/appCssSourceForTests.mjs";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const chatSource = readSourceFamily(join(__dirname, "../../../../app/pages/Chat/Chat.tsx"), "utf8");
const layoutSource = readSourceFamily(join(__dirname, "../../../../app/components/layout/MainLayout.tsx"), "utf8");
const appStyles = readAppCssSource();

test("chat message stack is bottom anchored when the conversation is short", () => {
  assert.match(chatSource, /flex min-h-0 flex-1 flex-col/);
  assert.match(chatSource, /chat-message-log mt-auto pb-2/);
});

test("chat page does not rely on large top padding for the first message", () => {
  assert.match(chatSource, /chat-transcript/);
  assert.match(chatSource, /chat-interaction-dock/);
  assert.doesNotMatch(chatSource, /pt-\[72px\]/);
  assert.doesNotMatch(chatSource, /md:pt-\[80px\]/);
});

test("mobile chat uses compact gutters and gives assistant bubbles the remaining row width", () => {
  assert.match(layoutSource, /main-shell companion-main/);
  assert.match(appStyles, /calc\(12px \+ var\(--safe-right\)\)/);
  assert.match(chatSource, /chat-transcript[^\n]*overflow-y-auto/);
  assert.match(chatSource, /msg\.role === "assistant"\s*\?\s*"w-full min-w-0"/);
  assert.match(chatSource, /msg\.role === "assistant"\s*&&\s*"flex-1"/);
});

test("mobile page shells avoid stacking a second wide edge gutter", () => {
  assert.match(
    appStyles,
    /\.page-shell\s*\{[^}]*padding-inline:\s*0;/,
  );
});

test("chat history boundary labels keep AA contrast in every theme", () => {
  const historyBoundary = chatSource.match(
    /\{\/\* 加载更多 \*\/\}([\s\S]*?)\{isRefreshing/,
  )?.[1] || "";

  assert.match(historyBoundary, /text-foreground\/68/);
  assert.doesNotMatch(historyBoundary, /text-muted-foreground\/(?:42|48)/);
});
