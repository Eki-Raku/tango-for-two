import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ChatComposer, measureChatComposerHeight, shouldSubmitChatComposerKey } from "../../../../app/components/chat/ChatComposer.tsx";

test("chat composer clamps long input at five lines and keeps its multiline state", () => {
  const result = measureChatComposerHeight({
    lineHeight: 24,
    scrollHeight: 240,
  });

  assert.equal(result.height, 130);
  assert.equal(result.overflowY, "auto");
  assert.equal(result.isMultiline, true);
});

test("chat composer does not submit Enter while IME composition is active", () => {
  assert.equal(shouldSubmitChatComposerKey({ key: "Enter", keyCode: 229, isComposing: true, shiftKey: false }), false);
  assert.equal(shouldSubmitChatComposerKey({ key: "Enter", keyCode: 229, isComposing: false, shiftKey: false }), false);
  assert.equal(shouldSubmitChatComposerKey({ key: "Enter", keyCode: 13, isComposing: false, shiftKey: false }), true);
});

test("chat composer keeps ordinary sending without a stop control and switches scene drafts in one field", () => {
  let sent = 0;
  const baseProps = {
    value: "继续聊下去",
    onChange() {},
    onSend: () => { sent += 1; },
  };

  const withDraft = renderToStaticMarkup(React.createElement(ChatComposer, baseProps));
  assert.doesNotMatch(withDraft, /aria-label="停止回复"/);
  assert.match(withDraft, /aria-label="发送"/);
  assert.doesNotMatch(withDraft, /补充|本轮回复|chat-composer-notice/);
  assert.doesNotMatch(withDraft, /aria-label="聊天输入"[^>]*disabled/);

  const sceneSpeechWithActionDraft = renderToStaticMarkup(React.createElement(ChatComposer, {
    ...baseProps,
    sceneMode: true,
    messageType: "text",
    actionValue: "轻轻推开门",
    onActionChange() {},
  }));
  // 场景模式只保留一个文本输入区域，非当前模式有草稿时在分段和预览条同步提示
  assert.equal(sceneSpeechWithActionDraft.match(/<textarea\b/g)?.length ?? 0, 1);
  assert.match(sceneSpeechWithActionDraft, /aria-label="聊天输入"/);
  assert.doesNotMatch(sceneSpeechWithActionDraft, /aria-label="动作输入"/);
  assert.match(sceneSpeechWithActionDraft, /role="radiogroup"[^>]*aria-label="输入模式"/);
  assert.match(sceneSpeechWithActionDraft, /动作[\s\S]*· 已填/);
  assert.match(sceneSpeechWithActionDraft, /待发动作/);
  assert.match(sceneSpeechWithActionDraft, /轻轻推开门/);
  assert.match(sceneSpeechWithActionDraft, /aria-label="清空待发动作"/);

  const sceneActionWithSpeechDraft = renderToStaticMarkup(React.createElement(ChatComposer, {
    ...baseProps,
    sceneMode: true,
    messageType: "action",
    actionValue: "",
    onActionChange() {},
  }));
  assert.equal(sceneActionWithSpeechDraft.match(/<textarea\b/g)?.length ?? 0, 1);
  assert.match(sceneActionWithSpeechDraft, /aria-label="动作输入"/);
  assert.doesNotMatch(sceneActionWithSpeechDraft, /aria-label="聊天输入"/);
  assert.match(sceneActionWithSpeechDraft, /说话[\s\S]*· 已填/);
  assert.match(sceneActionWithSpeechDraft, /待发说话/);
  assert.match(sceneActionWithSpeechDraft, /aria-label="发送"(?![^>]*disabled)/);

  const withoutDraft = renderToStaticMarkup(React.createElement(ChatComposer, {
    ...baseProps,
    value: "   ",
  }));
  assert.doesNotMatch(withoutDraft, /aria-label="停止回复"/);
  assert.match(withoutDraft, /disabled=""\s+aria-label="发送"/);
  assert.equal(sent, 0);
});
