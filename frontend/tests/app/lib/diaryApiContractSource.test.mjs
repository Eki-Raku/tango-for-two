import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readApiSource } from "../../helpers/apiSourceForTests.mjs";

const apiSource = readApiSource();
const diaryApiSource = apiSource.slice(
  apiSource.indexOf("getDiary(diaryId"),
  apiSource.indexOf("\n  },\n};", apiSource.indexOf("getDiary(diaryId")),
);

test("diary detail API exposes only diary content", () => {
  assert.ok(diaryApiSource, "memoryApi.getDiary should remain defined");
  assert.match(diaryApiSource, /request<\{ content: string \}>/);
  assert.doesNotMatch(diaryApiSource, /discovered|visibility/);
});
