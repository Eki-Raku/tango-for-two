import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readApiSource } from "../../helpers/apiSourceForTests.mjs";

const apiSource = readApiSource();

test("api requests do not propagate local identity override headers", () => {
  assert.equal(apiSource.includes(["X", "User", "Id"].join("-")), false);
  assert.match(apiSource, /headers\.Authorization = `Bearer /);
  assert.doesNotMatch(apiSource, /allowed_user_ids/);
});
