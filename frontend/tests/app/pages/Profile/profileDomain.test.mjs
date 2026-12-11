import assert from "node:assert/strict";
import test from "node:test";

import {
  genderLabel,
  maskContact,
  profileDisplayTimezone,
  validateProfileDraft,
} from "../../../../app/pages/Profile/profileDomain.ts";


test("profile validation marks the name field instead of returning only a toast", () => {
  assert.deepEqual(validateProfileDraft({ user_name: " ", gender: null, timezone: "Asia/Shanghai" }), {
    user_name: "请输入你的称呼",
  });
});

test("unset profile time uses the same display default instead of the browser timezone", () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = "America/Los_Angeles";
    assert.equal(profileDisplayTimezone({ user_timezone: null, display_timezone: null }), "Asia/Shanghai");
    assert.equal(profileDisplayTimezone({ user_timezone: "Asia/Tokyo", display_timezone: "Asia/Singapore" }), "Asia/Singapore");
    assert.equal(profileDisplayTimezone({ user_timezone: "Asia/Tokyo", display_timezone: null }), "Asia/Tokyo");
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});


test("gender labels stay descriptive and keep undisclosed as an explicit choice", () => {
  assert.equal(genderLabel("female"), "女性");
  assert.equal(genderLabel("undisclosed"), "不公开");
  assert.equal(genderLabel(null), "未填写");
});

 test("profile masks contact data without inventing a bound contact", () => {
  assert.equal(maskContact("alice@example.com", "email"), "al•••@example.com");
  assert.equal(maskContact("a@example.com", "email"), "a•••@example.com");
  assert.equal(maskContact("13812345678", "sms"), "138 •••• 5678");
  assert.equal(maskContact(null, "sms"), "未绑定");
 });
