import assert from "node:assert/strict";
import test from "node:test";
import { avatarTaskErrorMessage, avatarTaskFailureNotice } from "../../../app/lib/avatar-task-errors.ts";

test("historical upstream failure names the role and failed image task", () => {
  const message = avatarTaskFailureNotice({ error_code: "LLM-3005", error_message: "AI 服务暂时不可用，请稍后重试" }, "苍崎青子");
  assert.match(message, /^苍崎青子的画像生成失败：模型服务处理出错/);
  assert.match(message, /模型与网关/);
  assert.doesNotMatch(message, /上游|AI 服务暂时不可用/);
});

test("known causes give distinct advice and discard raw backend errors", () => {
  for (const [code, expected] of [["LLM-2002", /选择图像生成模型/], ["LLM-3001", /等待超时/],
    ["LLM-3002", /请求过多/], ["LLM-3003", /密钥、模型权限和额度/], ["LLM-3013", /内容审核/]]) {
    const message = avatarTaskErrorMessage({ error_code: code, error_message: "RuntimeError: raw upstream" });
    assert.match(message, expected);
    assert.doesNotMatch(message, /RuntimeError|raw upstream/);
  }
});

test("an uncertain result never invites repeated generation", () => {
  const message = avatarTaskErrorMessage({ error_code: "LLM-3014" });
  assert.match(message, /结果尚未确认/);
  assert.match(message, /可能仍在处理或计费/);
  assert.match(message, /请勿连续重新生成/);
});

test("unknown errors retain safe feedback without exposing exceptions", () => {
  assert.equal(avatarTaskErrorMessage({ error_code: "CUSTOM", error_message: "图片处理尚未完成" }), "图片处理尚未完成");
  assert.equal(avatarTaskErrorMessage({ error_code: "CUSTOM", error_message: "RuntimeError: private traceback" }), "本次画像任务未完成，请在任务页查看记录");
  assert.match(avatarTaskFailureNotice({ error_code: "AVATAR_STALE_ROLE_MEDIA" }), /^角色画像未应用：/);
});
