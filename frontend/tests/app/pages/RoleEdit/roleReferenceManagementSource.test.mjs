import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const base = new URL("../../../../app/pages/RoleEdit/", import.meta.url);
const settings = readFileSync(new URL("RoleEditMediaSettings.tsx", base), "utf8");
const view = readFileSync(new URL("RoleEditView.tsx", base), "utf8");
const controller = readFileSync(new URL("roleEditAvatarController.ts", base), "utf8");
const page = readFileSync(new URL("RoleEdit.tsx", base), "utf8");

// 保留基线两个能力用例；旧常驻面板/措辞及生成后立即 reload 的结构断言按新流程更新。
test("role edit renders and manages persisted avatar references", () => {
  assert.match(settings, /components\/role\/AppearanceReferencePack/);
  assert.match(page, /currentRole\?\.visual_reference_urls/);
  assert.match(page, /currentRole\?\.visual_reference_evidence/);
  assert.match(page, /evidenceLabel: evidence\?\.origin === "auto_discovered" \? "已核验来源" : "用户确认"/);
  assert.match(settings, /<AppearanceReferencePack/);
  assert.match(settings, /backendPath=\{runtime\.backendPath\}/);
  assert.match(settings, /onUploadReference=\{handleUploadRoleReference\}/);
  assert.match(settings, /onDeleteReference=\{handleDeleteRoleReference\}/);
  assert.match(controller, /avatarTaskErrorMessage\(avatarTask\)/);
  assert.match(controller, /await startAvatarGeneration\(currentRole\.role_id\)/);
  assert.match(controller, /application_status !== "applied"/);
  assert.match(controller, /refreshRoleMedia\(routeRoleId\)/);
  assert.doesNotMatch(controller, /此前头像生成未完成，请重新生成/);
});

test("role edit preserves the existing avatar action workflow", () => {
  assert.match(settings, /开始生成/);
  assert.match(settings, /上传图片/);
  assert.match(settings, /调整裁剪/);
  assert.match(settings, /handleDownloadRoleImage/);
  assert.match(controller, /phase: sourceIsPortrait \? "avatar" : "portrait"/);
  assert.match(controller, /await uploadRoleImages\(context\.roleId!, context\.portraitFile!, croppedFile/);
  assert.match(controller, /if \(cropState\.phase === "portrait"\)/);
});

test("references remain fully functional inside generation settings using P2 components", () => {
  assert.match(settings, /<DialogContent/);
  assert.match(settings, /<AppearanceReferencePack roleId=\{routeRoleId\}/);
  assert.match(settings, /onUploadReference=\{handleUploadRoleReference\}/);
  assert.match(settings, /onDeleteReference=\{handleDeleteRoleReference\}/);
  assert.match(settings, /<T2FileTrigger/);
  assert.match(settings, /captureSelectionOwner=\{captureAvatarSelectionOwner\}/);
  assert.doesNotMatch(view, /<AppearanceReferencePack/);
});

test("completion refreshes applied media; optional recrop stays available", () => {
  assert.match(controller, /refreshRoleMedia\(routeRoleId\)/);
  assert.match(controller, /application_status !== "applied"/);
  assert.match(settings, /调整裁剪/);
  assert.doesNotMatch(controller, /void openGeneratedImage/);
  assert.match(controller, /mediaRevision: context.mediaRevision/);
});
