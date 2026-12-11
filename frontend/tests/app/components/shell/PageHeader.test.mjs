import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PageHeader } from "../../../../app/components/ui/page-header.tsx";

import {
  validatePageHeaderProps,
  MAX_TITLE_LENGTH,
} from "../../../../app/components/ui/pageHeaderModel.ts";

test("page titles remain accessible without a hero or empty toolbar", () => {
  const html = renderToStaticMarkup(React.createElement(PageHeader, {title: "设置"}));
  assert.equal(html, '<h1 class="sr-only">设置</h1>');
});

test("actual page actions remain in a compact content toolbar", () => {
  const html = renderToStaticMarkup(React.createElement(PageHeader, {title: "角色", action: React.createElement("button", null, "创建角色")}));
  assert.match(html, /page-toolbar/);
  assert.match(html, /<button>创建角色<\/button>/);
  assert.doesNotMatch(html, /hero|min-h-12/);
});

test("MAX_TITLE_LENGTH = 4 (spec § 5.1: '一词标题，最多 4 字')", () => {
  assert.equal(MAX_TITLE_LENGTH, 4);
});

test("validatePageHeaderProps: 1-char title is OK", () => {
  const result = validatePageHeaderProps({ title: "记忆" });
  assert.equal(result.ok, true);
});

test("validatePageHeaderProps: 4-char title is OK (boundary)", () => {
  const result = validatePageHeaderProps({ title: "用户设置" });
  assert.equal(result.ok, true);
});

test("validatePageHeaderProps: 5-char title fails (rule 1)", () => {
  const result = validatePageHeaderProps({ title: "用户设置页" });
  assert.equal(result.ok, false);
  assert.match(result.reason, /title.*超过/);
});

test("validatePageHeaderProps: empty title fails", () => {
  const result = validatePageHeaderProps({ title: "" });
  assert.equal(result.ok, false);
});

test("validatePageHeaderProps: whitespace-only title fails", () => {
  const result = validatePageHeaderProps({ title: "   " });
  assert.equal(result.ok, false);
});

test("validatePageHeaderProps: title with surrounding whitespace is trimmed and accepted", () => {
  const result = validatePageHeaderProps({ title: "  记忆  " });
  assert.equal(result.ok, true);
});

test("validatePageHeaderProps: trimmed title still over 4 chars fails", () => {
  const result = validatePageHeaderProps({ title: "  用户设置页  " });
  assert.equal(result.ok, false);
  assert.match(result.reason, /title.*超过/);
});

test("validatePageHeaderProps: GPT-flavored title flagged via voice-lint", () => {
  // "每日回声" is exactly 4 chars (within length limit) AND in voice-lint catalog.
  const result = validatePageHeaderProps({ title: "每日回声" });
  assert.equal(result.ok, false);
  assert.match(result.reason, /voice-lint/);
});
