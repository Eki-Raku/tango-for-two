import assert from "node:assert/strict";
import test from "node:test";
import { applyRoleReadReceipts } from "../../../app/stores/chat/roleReadReceipts.ts";

test("read receipts target exact user ids and preserve first read on duplicate delivery", () => {
  const messages = [{ id: "10", role: "user" }, { id: "11", role: "user" }, { id: "12", role: "assistant" }];
  const read = applyRoleReadReceipts(messages, [{ history_id: 10, read_at: 100 }, { history_id: 12, read_at: 100 }]);
  assert.equal(read[0].roleReadAt, 100);
  assert.equal(read[1].roleReadAt, undefined);
  assert.equal(read[2].roleReadAt, undefined);
  assert.equal(applyRoleReadReceipts(read, [{ history_id: 10, read_at: 200 }])[0].roleReadAt, 100);
});

test("malformed or absent receipts cannot mark a message read", () => {
  const messages = [{ id: "10", role: "user" }];
  assert.deepEqual(applyRoleReadReceipts(messages), messages);
  assert.deepEqual(applyRoleReadReceipts(messages, [{ history_id: 10, read_at: NaN }, { history_id: -10, read_at: 50 }]), messages);
});
