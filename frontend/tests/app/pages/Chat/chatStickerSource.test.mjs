import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readApiSource } from "../../../helpers/apiSourceForTests.mjs";
import { readChatStoreSource } from "../../../helpers/chatStoreSourceForTests.mjs";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";


const apiSource = readApiSource();
const storeSource = readChatStoreSource();
const chatSource = readSourceFamily(new URL("../../../../app/pages/Chat/Chat.tsx", import.meta.url), "utf8");
const composerSource = readSourceFamily(new URL("../../../../app/components/chat/ChatComposer.tsx", import.meta.url), "utf8");

test("chat API and store send owned sticker ids without accepting asset urls", () => {
  assert.match(apiSource, /sendSticker\([\s\S]*?sticker_id: stickerId/);
  assert.doesNotMatch(apiSource.match(/sendSticker\([\s\S]*?\n  },/)?.[0] ?? "", /asset_url/);
  assert.match(storeSource, /sendSticker: async/);
  assert.match(storeSource, /stickerMetadata:/);
  const sendStickerSlice = storeSource.match(/sendSticker: async[\s\S]*?appendHumanizedReplyPart:/)?.[0] ?? "";
  assert.match(sendStickerSlice, /if \(controller\.signal\.aborted\) \{\s*set\([\s\S]*?isSending: false/);
});

test("chat renders sticker snapshots and does not offer voice playback for image-only messages", () => {
  assert.match(chatSource, /msg\.stickerMetadata/);
  assert.match(chatSource, /<ChatImageMessage image=\{msg\.stickerMetadata\}/);
  assert.doesNotMatch(chatSource, /handleReadAloud|朗读|语音播放/);
});

test("composer opens the account sticker library inside the current chat", () => {
  assert.match(composerSource, /UserStickerPanel/);
  assert.doesNotMatch(composerSource, /roleApi\.fetchStickers|edit#role-stickers/);
  assert.match(composerSource, /onSendSticker/);
  assert.match(composerSource, /aria-label="选择表情包"/);
});
