import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const managerSource = readSourceFamily(new URL("../../../../app/components/role/RoleStickerManager.tsx", import.meta.url), "utf8");
const roleEditSource = readSourceFamily(new URL("../../../../app/pages/RoleEdit/RoleEdit.tsx", import.meta.url), "utf8");

test("role sticker manager owns upload, ordering, deletion, and stable image cells", () => {
  assert.match(managerSource, /roleApi\.fetchStickers/);
  assert.match(managerSource, /roleApi\.uploadSticker/);
  assert.match(managerSource, /roleApi\.reorderStickers/);
  assert.match(managerSource, /roleApi\.deleteSticker/);
  assert.match(managerSource, /accept="image\/png,image\/jpeg,image\/webp,image\/gif"/);
  assert.match(managerSource, /assetUrl=\{sticker\.asset_url\}/);
  assert.match(managerSource, /AuthenticatedAssetImage/);
  assert.match(managerSource, /useUiRequestOwner/);
  assert.match(managerSource, /aria-label={`向前移动/);
  assert.match(managerSource, /aria-label={`向后移动/);
  assert.match(managerSource, /aria-label={`删除/);
  assert.doesNotMatch(managerSource, /sendSticker|发送表情包|chatApi/);
});

test("role edit mounts one dedicated sticker management section without voice settings", () => {
  assert.match(roleEditSource, /components\/role\/RoleStickerManager/);
  assert.match(roleEditSource, /<RoleStickerManager/);
  assert.match(roleEditSource, /roleId={currentRole\.role_id}/);
  assert.match(roleEditSource, /onToast={setToastMsg}/);
  assert.equal((roleEditSource.match(/<RoleStickerManager\b/g) ?? []).length, 1);
  assert.doesNotMatch(roleEditSource, /role-voice-title|语音设置/);
});
