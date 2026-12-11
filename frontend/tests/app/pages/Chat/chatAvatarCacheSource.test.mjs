import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const chatSource = readSourceFamily(new URL("../../../../app/pages/Chat/Chat.tsx", import.meta.url), "utf8");
const roleImageSource = readFileSync(new URL("../../../../app/lib/role-image-source.ts", import.meta.url), "utf8");
const detailSource = readFileSync(new URL("../../../../app/hooks/useCurrentRoleDetail.ts", import.meta.url), "utf8");

test("chat uses account-scoped role image metadata instead of the legacy global avatar", () => {
  assert.match(chatSource, /selectRoleImageSource/);
  assert.match(chatSource, /useAuthenticatedAssetUrl\(\s*selectRoleImageSource\(options, options\.roleDetail\)/);
  assert.match(roleImageSource, /readCachedRoleImageUrl/);
  assert.match(detailSource, /writeCachedRoleImageUrl/);
  assert.match(roleImageSource, /detail\?\.role_id === scope\.roleId/);
  assert.doesNotMatch(chatSource, /roleDetail\?\.avatar_url \|\| roleDetail\?\.portrait_url \|\| config\.avatarUrl/);
  assert.doesNotMatch(chatSource, /setRoleDetail\(null\);\s*void roleApi\.fetchDetail/);
});
