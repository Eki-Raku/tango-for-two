import assert from "node:assert/strict";
import test from "node:test";

test("single-field search challenge points to the existing editable field, not an unavailable skip action", () => {
  const input = { status: "error", error_code: "WS-3006", error_message: "搜索站要求人工验证，或跳过检索" };
  const out = resolveWorkshopError(input, true);
  assert.equal(out.code, "WS-3006");
  assert.match(out.message, /检索受限/);
  assert.match(out.message, /手动填写/);
  assert.doesNotMatch(out.message, /跳过检索/);
  assert.equal(resolveWorkshopError(input).message, input.error_message);
});

import { resolveWorkshopError } from "../../../../app/features/role-workshop/errorMessages.ts";
import { lookupUserMessage } from "../../../../app/lib/error-messages.ts";
import { ApiError } from "../../../../app/lib/api-error.ts";

const legacyBudgetMessage = "今日模型预算不足，请在设置中查看用量或调整预算";
for (const [label, input] of [
  ["async error envelope", { status: "error", error_code: "LLM-2006", error_message: legacyBudgetMessage }],
  ["persisted error without status", { error_code: "LLM-2006", error_message: legacyBudgetMessage }],
  ["restored task with only its error code", { error_code: "LLM-2006", error_message: "" }],
  ["ApiError carrying old guidance", new ApiError({ errorCode: "LLM-2006", httpStatus: 429, userMessage: legacyBudgetMessage })],
]) test(`budget recovery uses current permission-safe guidance for ${label}`, () => {
  const original = { ...input };
  for (const singleField of [false, true]) {
    const out = resolveWorkshopError(input, singleField);
    assert.equal(out.code, "LLM-2006");
    assert.equal(out.message, lookupUserMessage("LLM-2006"));
    assert.match(out.message, /账号可用Credits不足以预留本次请求/);
    assert.match(out.message, /请在设置中查看本周期额度/);
    assert.doesNotMatch(out.message, /调整预算|今日.*00|明天/);
  }
  assert.deepEqual({ ...input }, original, "historical task errors are not rewritten");
});

test("non-budget task errors retain their own guidance", () => {
  const input = { error_code: "LLM-3001", error_message: "合成连接暂时中断，请稍后重试" };
  assert.equal(resolveWorkshopError(input).message, input.error_message);
});

test("resolves backend envelope error_code+error_message", () => {
  const env = { status: "error", error_code: "WS-3001", error_message: "找不到「丛雨」的资料" };
  const out = resolveWorkshopError(env);
  assert.equal(out.code, "WS-3001");
  assert.match(out.message, /未找到角色资料/);
  assert.match(out.message, /核对角色名与作品/);
  assert.doesNotMatch(out.message, /换个名字/);
});

test("falls back to local map when only code is provided", () => {
  const env = { status: "error", error_code: "WS-3002", error_message: "" };
  const out = resolveWorkshopError(env);
  assert.equal(out.code, "WS-3002");
  assert.match(out.message, /生成超时/);
});

test("returns WS-9999 for unknown shape", () => {
  const out = resolveWorkshopError({});
  assert.equal(out.code, "WS-9999");
  assert.match(out.message, /操作失败/);
});

test("returns WS-9999 for thrown Error with no shape", () => {
  const out = resolveWorkshopError(new Error("network down"));
  assert.equal(out.code, "WS-9999");
});

test("resolves ApiError into ResolvedError", () => {
  const apiError = {
    name: "ApiError",
    errorCode: "LLM-3001",
    userMessage: "AI 那边响应太慢，请稍后重试",
  };
  const out = resolveWorkshopError(apiError);
  assert.equal(out.code, "LLM-3001");
  assert.equal(out.message, "AI 那边响应太慢，请稍后重试");
});

test("whitespace-only error_message falls back to dictionary", () => {
  const env = { status: "error", error_code: "WS-3002", error_message: "   " };
  const out = resolveWorkshopError(env);
  assert.equal(out.code, "WS-3002");
  assert.match(out.message, /生成超时/);
});

test("old server wording uses the current retry message without hiding field details", () => {
  assert.equal(resolveWorkshopError({ status: "error", error_code: "WS-3004", error_message: "AI 这次没理解我的要求" }).message,
    "生成失败，请稍后再试");
  assert.equal(resolveWorkshopError({ status: "error", error_code: "WS-3005", error_message: "以下字段内容不足，已留空位供补充：background" }).message,
    "以下字段内容不足，已留空位供补充：background");
  assert.equal(resolveWorkshopError({ status: "error", error_code: "WS-3005", error_message: "AI 在以下字段产出不足，已补占位条：background" }).message,
    "未生成：背景故事");
});

test("truncated generation uses a precise safe message", () => {
  const out = resolveWorkshopError({ status: "error", error_code: "WS-3008", error_message: "internal provider payload" });
  assert.equal(out.code, "WS-3008");
  assert.equal(out.message, "生成内容未完整返回，请重试；已有内容已保留");
});

test("unknown WS code falls back to UNKNOWN message but keeps the code", () => {
  const env = { status: "error", error_code: "WS-7777", error_message: "" };
  const out = resolveWorkshopError(env);
  assert.equal(out.code, "WS-7777");
  assert.match(out.message, /操作失败/);
});

test("paused avatar generation keeps the draft and explains explicit create without avatar", () => {
  for (const input of [{ status: "error", error_code: "ROLE-4002", error_message: "maintenance" },
    { name: "ApiError", errorCode: "ROLE-4002", userMessage: "maintenance" }]) {
    const out = resolveWorkshopError(input);
    assert.equal(out.code, "ROLE-4002");
    assert.match(out.message, /请稍后重试/);
    assert.match(out.message, /“暂不生成”后创建角色/);
  }
});
