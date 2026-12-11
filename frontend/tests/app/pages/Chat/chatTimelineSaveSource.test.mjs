import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";

import { readAppCssSource } from "../../../helpers/appCssSourceForTests.mjs";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const chatSource = readSourceFamily(new URL("../../../../app/pages/Chat/Chat.tsx", import.meta.url), "utf8");
const appStyles = readAppCssSource();

function assertSourceMatches(source, pattern, message) {
  assert.equal(pattern.test(source), true, message);
}

function assertSourceOmits(source, pattern, message) {
  assert.equal(pattern.test(source), false, message);
}

function sourceBetween(source, start, end) {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  assert.notEqual(startIndex, -1, `missing source marker: ${start}`);
  assert.notEqual(endIndex, -1, `missing source marker: ${end}`);
  return source.slice(startIndex, endIndex);
}

const messageMapSource = fs.readFileSync(new URL("../../../../app/pages/Chat/ChatTranscriptRow.tsx", import.meta.url), "utf8");
const assistantAvatarMarker = '{msg.role === "assistant" ? messageAvatar : null}';
const bubbleRowMarker = '<div className="chat-message-bubble-row">';
const userAvatarMarker = '{msg.role === "user" ? messageAvatar : null}';
const bubbleRowSource = sourceBetween(messageMapSource, bubbleRowMarker, userAvatarMarker);

function findJsxElementsByClassName(sourceFile, className) {
  const matches = [];

  function visit(node) {
    if (ts.isJsxElement(node)) {
      const classAttribute = node.openingElement.attributes.properties.find((property) => (
        ts.isJsxAttribute(property)
        && property.name.text === "className"
        && property.initializer
        && ts.isStringLiteral(property.initializer)
        && property.initializer.text.split(/\s+/).includes(className)
      ));
      if (classAttribute) matches.push(node);
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return matches;
}

function descendantIdentifiers(node) {
  const identifiers = [];

  function visit(descendant) {
    if (ts.isIdentifier(descendant)) identifiers.push(descendant.text);
    ts.forEachChild(descendant, visit);
  }

  ts.forEachChild(node, visit);
  return identifiers;
}

test("chat removes the old floating chapter product and permanent branch command", () => {
  assert.doesNotMatch(chatSource, /对话章节/);
  assert.doesNotMatch(chatSource, /开启空白新章节/);
  assert.doesNotMatch(chatSource, /从这里继续/);
  assert.doesNotMatch(chatSource, /fetchChapters/);
});

test("chat has no save entry", () => {
  assert.doesNotMatch(chatSource, /ChatTimelineControl|打开存档/);
});

test("the message renderer cannot open or create a Save", () => {
  assertSourceOmits(chatSource, /ChatMessageSaveAction/, "Chat.tsx must not import or render ChatMessageSaveAction");
  assertSourceOmits(
    messageMapSource,
    /ChatTimelineControl|(?:navigate\s*\(|\bto=)[\s\S]{0,160}\/saves\b|aria-label=[^\n]*(?:存档|保存)/,
    "message rows must not link or navigate to the Save page or render a Save control",
  );
  assertSourceOmits(
    messageMapSource,
    /(?:chatApi\.)?createSave\s*\(|(?:save|archive)(?:Point)?Dialog|<(?:Save|Archive)(?:Point)?Dialog\b|<ThemedDialog\b|pendingSave/i,
    "message rows must not create a Save or render a Save dialog",
  );
  assertSourceOmits(messageMapSource, /history_id/, "message rows must not create a Save from a message history id");
});

test("failed-message control describes handling the failure instead of immediate resend", () => {
  assert.deepEqual(
    {
      handlesFailure: /处理(?:回复|发送)失败的消息/.test(messageMapSource),
      promisesImmediateResend: /aria-label="重发消息"/.test(messageMapSource),
    },
    { handlesFailure: true, promisesImmediateResend: false },
  );
});

test("failed-user retry stays beside its bubble after playback retirement", () => {
  assertSourceMatches(chatSource, /chat-message-bubble-row/, "Chat.tsx must group each bubble with its side actions");
  assertSourceMatches(chatSource, /chat-message-side-action/, "Chat.tsx must expose a semantic side-action wrapper");
  assertSourceMatches(
    chatSource,
    /isFailedUserMessage[\s\S]*?chat-message-side-action" data-side="left"[\s\S]*?openFailure/,
    "failed user retry belongs on the left side of the bubble",
  );
  assertSourceOmits(chatSource, /handleReadAloud|朗读|语音播放/, "retired playback controls must stay absent");
  assertSourceOmits(chatSource, /className="mt-1 flex items-center gap-1"/, "playback must not render in the old row below the bubble");
  assertSourceMatches(appStyles, /\.chat-message-bubble-row\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*flex-end;/s, "the bubble row must bottom-align side actions with the bubble");
  assertSourceMatches(appStyles, /\.chat-message-side-action\[data-side="left"\]\s*\{[^}]*order:\s*-1\b/s, "left side actions must precede the bubble");
  assertSourceMatches(appStyles, /\.chat-message-side-action\[data-side="right"\]\s*\{[^}]*order:\s*1\b/s, "right side actions must follow the bubble");

  const chatAst = ts.createSourceFile(
    "../../../../app/pages/Chat/Chat.tsx",
    chatSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const bubbleRows = findJsxElementsByClassName(chatAst, "chat-message-bubble-row");
  assert.equal(bubbleRows.length, 1, "Chat.tsx must have exactly one chat-message-bubble-row JSX template");
  assert.equal(
    descendantIdentifiers(bubbleRows[0]).includes("messageAvatar"),
    false,
    "messageAvatar must not be an AST descendant of chat-message-bubble-row",
  );

  assertSourceOmits(bubbleRowSource, /messageAvatar/, "source-order guard: avatars must remain outside the bubble row");

  const assistantAvatarIndex = messageMapSource.indexOf(assistantAvatarMarker);
  const bubbleRowIndex = messageMapSource.indexOf(bubbleRowMarker, assistantAvatarIndex);
  const userAvatarIndex = messageMapSource.indexOf(userAvatarMarker, bubbleRowIndex + bubbleRowMarker.length);
  assert.ok(
    assistantAvatarIndex >= 0 && assistantAvatarIndex < bubbleRowIndex && bubbleRowIndex < userAvatarIndex,
    "assistant avatar must precede the bubble row and user avatar must follow it",
  );
});
