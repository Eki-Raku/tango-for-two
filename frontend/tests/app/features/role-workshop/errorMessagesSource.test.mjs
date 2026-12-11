import test from "node:test";
import assert from "node:assert/strict";

import { WORKSHOP_ERROR_MESSAGES } from "../../../../app/features/role-workshop/constants.ts";

test("workshop configuration failures direct users to administrator-managed model purposes", () => {
  for (const code of ["WS-2002", "WS-2003", "WS-2004"]) {
    const message = WORKSHOP_ERROR_MESSAGES[code];
    assert.match(message, /管理员/);
    assert.doesNotMatch(message, /设置 -> 模型配置|API Key|Provider|DuckDuckGo/);
  }
  assert.match(WORKSHOP_ERROR_MESSAGES["WS-2003"], /搜索用途/);
  assert.equal(WORKSHOP_ERROR_MESSAGES["WS-3103"], undefined);
});
