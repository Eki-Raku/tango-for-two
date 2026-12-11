import assert from "node:assert/strict";
import test from "node:test";
import { personalUsagePurposeLabel } from "../../../../app/features/settings/personalUsagePurpose.ts";

test("model purposes previously grouped as other have distinct human labels", () => {
  assert.equal(personalUsagePurposeLabel("life.advance"), "生活推进");
  assert.equal(personalUsagePurposeLabel("memory.deep_recall"), "回顾往事");
  assert.equal(personalUsagePurposeLabel("avatar.subject_localization"), "图片主体定位");
  assert.equal(personalUsagePurposeLabel("chat.reply"), "聊天");
});

test("new purposes remain distinguishable and missing purposes are stated explicitly", () => {
  assert.equal(personalUsagePurposeLabel(" future.alpha "), "其他用途 · future.alpha");
  assert.notEqual(personalUsagePurposeLabel("future.alpha"), personalUsagePurposeLabel("future.beta"));
  assert.equal(personalUsagePurposeLabel("  "), "未记录用途");
  assert.equal(personalUsagePurposeLabel("constructor"), "其他用途 · constructor");
});

test("已注册的记忆、图像、模型诊断及搜索用途有明确名称", () => {
  for (const [purpose, label] of [["memory.consolidate", "整理记忆"], ["chat.photo.describe", "理解聊天图片"], ["vision.inspect", "图像理解"], ["platform_models.test", "平台模型测试"], ["my_models.test", "自定义模型测试"], ["owner_models.web_search_test", "搜索模型测试"], ["search_api.web", "网页搜索"], ["search_api.image", "图片搜索"]]) {
    assert.equal(personalUsagePurposeLabel(purpose), label);
  }
  assert.equal(personalUsagePurposeLabel("memory.extract"), "其他用途 · memory.extract");
});
