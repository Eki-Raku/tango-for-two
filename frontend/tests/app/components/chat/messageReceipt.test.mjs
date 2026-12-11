import assert from "node:assert/strict";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";
import test from "node:test";

import { lastUserMessageReceipt } from "../../../../app/components/chat/messageReceipt.ts";

const chatViewSource = readSourceFamily(new URL("../../../../app/pages/Chat/ChatView.tsx", import.meta.url), "utf8");

test("receipt follows only the last own message and uses only a durable read fact (G-H5)", () => {
  assert.equal(lastUserMessageReceipt([], false), null);
  assert.equal(lastUserMessageReceipt([{ role: "assistant" }], false), null);
  assert.deepEqual(
    lastUserMessageReceipt([{ role: "user" }, { role: "assistant" }, { role: "user" }], false),
    { index: 2, label: "已送达" },
  );
  assert.deepEqual(lastUserMessageReceipt([{ role: "user" }], true), { index: 0, label: "已送达" });
  assert.deepEqual(
    lastUserMessageReceipt([{ role: "user" }, { role: "assistant" }], false),
    { index: 0, label: "已送达" },
  );
});

test("no receipt while the last own message is sending or failed", () => {
  assert.equal(lastUserMessageReceipt([{ role: "user", deliveryState: "sending" }], false), null);
  assert.equal(lastUserMessageReceipt([{ role: "user", deliveryState: "failed" }], true), null);
});

test("chat view renders the receipt and a three-dot typing bubble", () => {
  assert.match(chatViewSource, /lastUserMessageReceipt\(messages,\s*isRoleTyping\)/);
  assert.match(chatViewSource, /className="chat-message-receipt"/);
  assert.match(chatViewSource, /className="chat-typing-dots"/);
  assert.match(chatViewSource, /className="chat-typing-row[^"]*"[\s\S]*?<ChatMessageAvatar[\s\S]*?role="assistant"/);
  assert.match(chatViewSource, /aria-label=\{`\$\{roleDisplayName\}正在输入`\}/);
});

 test("durable read survives stopped typing and rejects invalid timestamps", () => {
  assert.deepEqual(lastUserMessageReceipt([{ role: "user", roleReadAt: 123 }], false), { index: 0, label: "已读" });
  for (const roleReadAt of [0, -1, NaN, Infinity]) {
    assert.equal(lastUserMessageReceipt([{ role: "user", roleReadAt }], true).label, "已送达");
  }
});
