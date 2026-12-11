import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const roleDetailSource = readFileSync(new URL("../../../../app/hooks/useCurrentRoleDetail.ts", import.meta.url), "utf8");
const roleImageSource = readFileSync(new URL("../../../../app/lib/role-image-source.ts", import.meta.url), "utf8");
const groupingUrl = new URL("../../../../app/components/chat/messageAvatarGrouping.ts", import.meta.url);
const chatSource = [
  "../../../../app/pages/Chat/Chat.tsx",
  "../../../../app/components/chat/ChatMessageAvatar.tsx",
]
  .map((path) => readSourceFamily(new URL(path, import.meta.url), "utf8"))
  .join("\n");

test("the head of each same-speaker group within two minutes shows the avatar (G-H2)", async () => {
  assert.equal(existsSync(fileURLToPath(groupingUrl)), true, "message avatar grouping helper is missing");
  const { isFirstMessageInGroup, MESSAGE_GROUP_WINDOW_MS } = await import(groupingUrl.href);
  assert.equal(MESSAGE_GROUP_WINDOW_MS, 120_000);
  const t0 = 1_760_000_000_000;
  const messages = [
    { role: "assistant", timestamp: t0 },
    { role: "assistant", timestamp: t0 + 60_000 },
    { role: "assistant", timestamp: t0 + 60_000 + 120_001 },
    { role: "user", timestamp: t0 + 300_000 },
    { role: "user", timestamp: t0 + 310_000 },
    { role: "user" },
    { role: "assistant", timestamp: t0 + 320_000 },
  ];

  assert.deepEqual(
    messages.map((_, index) => isFirstMessageInGroup(messages, index)),
    [true, false, true, true, false, true, true],
  );
});

test("chat wires account and role avatars into grouped message rows", () => {
  assert.match(chatSource, /useAuthStore\(selectAuthUser\)/);
  assert.match(
    chatSource,
    /useAuthenticatedAssetUrl\(\s*options\.userAvatarUrl,\s*options\.backendPath,\s*options\.accountId,?\s*\)/,
  );
  assert.match(chatSource, /isFirstMessageInGroup\(messages,\s*index\)/);
  assert.match(chatSource, /<AvatarImage/);
  assert.match(chatSource, /roleDetail = useCurrentRoleDetail\(options\)/);
  assert.match(roleDetailSource, /acquireRoleDetailRequest\(key, \(\) => roleApi\.fetchDetail\(options\.roleId, backendPath\)\)/);
  assert.match(roleDetailSource, /!isCurrent\(\) \|\| detail\.role_id !== options\.roleId/);
  assert.match(chatSource, /useChatPresentation\(\{[\s\S]*?roleDetail,/);
  assert.match(chatSource, /selectRoleImageSource\(options, options\.roleDetail\)/);
  assert.match(roleImageSource, /detail\?\.role_id === scope\.roleId/);
  assert.match(roleImageSource, /current\?\.avatar_url\?\.trim\(\)/);
  assert.match(roleImageSource, /readCachedRoleImageUrl\(scope\)/);
  assert.doesNotMatch(chatSource, /config\.avatarUrl/);
  assert.match(chatSource, /className="size-9 shrink-0/);
  assert.match(chatSource, /items-end/);
});

test("chat avatar images stay clickable to their owner pages", () => {
  assert.doesNotMatch(
    chatSource,
    /if \(!src && fallbackHref\)/,
    "real avatar images must not bypass the profile/role-management link",
  );
  assert.match(chatSource, /to=\{fallbackHref\}/);
  assert.match(chatSource, /fallbackHref=\{msg\.role === "user"\s*\?\s*"\/profile"/);
  assert.match(chatSource, /: roleId \? `\/roles\/\$\{roleId\}\/edit` : undefined/);
});

test("role editor requires one portrait crop and one square avatar crop", () => {
  const roleEditSource = readSourceFamily(new URL("../../../../app/pages/RoleEdit/RoleEdit.tsx", import.meta.url), "utf8");
  assert.match(roleEditSource, /type CropPhase = "portrait" \| "avatar"/);
  assert.match(roleEditSource, /portraitFile/);
  assert.match(roleEditSource, /aspect=\{cropState\?\.phase === "avatar" \? 1 : 240 \/ 340\}/);
  assert.match(roleEditSource, /if \(cropState\.phase === "portrait"\)[\s\S]*phase: "avatar", portraitFile: croppedFile/);
  assert.match(roleEditSource, /uploadRoleImages\(context\.roleId!, context\.portraitFile!, croppedFile/);
  assert.match(roleEditSource, /mediaRevision: context\.mediaRevision/);
  assert.match(roleEditSource, /originalAssetId: context\.originalAssetId/);
  assert.match(roleEditSource, /operationId: context\.operationId/);
});
