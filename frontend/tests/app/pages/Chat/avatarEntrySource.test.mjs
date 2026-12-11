import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { readAppCssSource } from "../../../helpers/appCssSourceForTests.mjs";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const rolesSource = readSourceFamily(new URL("../../../../app/pages/Roles/Roles.tsx", import.meta.url), "utf8");
const roleEditSource = readSourceFamily(new URL("../../../../app/pages/RoleEdit/RoleEdit.tsx", import.meta.url), "utf8");
const appCss = readAppCssSource();
const mediaUrl = new URL("../../../../app/components/role/RoleAvatarMedia.tsx", import.meta.url);
const mediaSource = existsSync(mediaUrl) ? readSourceFamily(mediaUrl, "utf8") : "";

test("role cards do not expose avatar upload or cropper controls", () => {
  assert.doesNotMatch(rolesSource, /上传头像|更换头像/);
  assert.doesNotMatch(rolesSource, /handleRequestAvatarChange|handleAvatarFileSelected|T2AvatarCropper/);
  assert.doesNotMatch(rolesSource, /type="file"[\s\S]*accept="image\/png,image\/jpeg,image\/webp"/);
});

test("role edit page owns the manual avatar upload entry", () => {
  assert.match(roleEditSource, /上传图片/);
  assert.match(roleEditSource, /<T2FileTrigger label="上传图片"/);
  assert.match(roleEditSource, /handleAvatarFileSelected/);
  assert.match(roleEditSource, /accept="image\/png,image\/jpeg,image\/webp" disabled=\{avatarBusy\}/);
  assert.match(roleEditSource, /captureSelectionOwner=\{captureAvatarSelectionOwner\}/);
  assert.match(roleEditSource, /onFileSelect=\{file => closeThen\(\(\) => handleAvatarFileSelected\(file\)\)\}/);
  assert.match(roleEditSource, /uploadRoleImages\(context\.roleId!,\s*context\.portraitFile!,\s*croppedFile/);
  assert.match(roleEditSource, /if \(!context\.isCurrent\?\.\(\) \|\| roleEditingLocked\) return/);
  assert.match(roleEditSource, /if \(context\.isCurrent\?\.\(\) && receipt\)/);
});

// 原常驻三个动作改为紧凑媒体条和用户主动打开的设置，能力仍逐项保留。
test("role profile exposes image previews and manual actions with optional generation settings", () => {
  assert.match(roleEditSource, /<section aria-label="角色图片"/);
  assert.match(roleEditSource, /角色卡片/);
  assert.match(roleEditSource, /currentRole\.avatar_url\s*\|\|\s*currentRole\.portrait_url/);
  assert.match(roleEditSource, /<Dialog open=\{open && !currentRole\.archived_at\}[\s\S]*<DialogTitle>生成角色图片<\/DialogTitle>/);
  assert.match(roleEditSource, /开始生成/);
  assert.match(roleEditSource, /上传图片/);
  assert.match(roleEditSource, /调整裁剪/);
  assert.match(roleEditSource, /调整裁剪/);
  assert.match(roleEditSource, /handleRecropAvatar/);
  assert.doesNotMatch(roleEditSource, /AI 生成半身像|上传角色图片/);
});

test("role edit avatar settings expose explicit download alongside manual upload", () => {
  assert.match(roleEditSource, /import \{ RoleAvatarMedia \} from "~\/components\/role\/RoleAvatarMedia"/);
  assert.match(roleEditSource, /<RoleAvatarMedia/);
  assert.match(roleEditSource, /handleDownloadRoleImage/);
  assert.match(roleEditSource, /<Download[\s\S]*下载当前图片/);
  assert.match(roleEditSource, /onClick=\{\(\) => void handleDownloadRoleImage\(\)\}/);
  assert.match(roleEditSource, /hasRoleImage \? <T2Button variant="ghost" disabled=\{avatarBusy\}/);
  assert.match(roleEditSource, /const source = currentRole\?\.portrait_url \|\| currentRole\?\.avatar_url/);
  assert.match(roleEditSource, /await fetchAssetBlob\(source, runtime\.backendPath\)/);
  assert.match(roleEditSource, /<T2FileTrigger label="上传图片"/);
});

test("role edit page can recrop the chat avatar from the current saved image", () => {
  assert.match(roleEditSource, /handleRecropAvatar/);
  assert.match(roleEditSource, /currentRole\?\.original_url \|\| currentRole\?\.portrait_url \|\| currentRole\?\.avatar_url/);
  assert.match(roleEditSource, /phase: sourceIsPortrait \? "avatar" : "portrait"/);
  assert.match(roleEditSource, /portraitFile: sourceIsPortrait \? new File\(\[blob\]/);
  assert.match(roleEditSource, /hasRoleImage \? <T2Button variant="outline" disabled=\{avatarBusy\}/);
});

test("avatar failures keep the concrete backend recovery message", () => {
  assert.doesNotMatch(roleEditSource, /此前头像生成未完成，请重新生成/);
  assert.match(roleEditSource, /avatarTaskErrorMessage\(avatarTask\)/);
  assert.match(roleEditSource, /avatarError && <p role="alert"/);
  assert.match(roleEditSource, /errorUserMessage\(error, "头像任务创建失败，请重试"\)/);
});

test("avatar generation has visible loading states and duplicate-click guards", () => {
  assert.match(roleEditSource, /avatarBusy/);
  assert.match(roleEditSource, /const generationBusy = avatarGenerationPaused \|\| generatingAvatar \|\| avatarBusy/);
  assert.match(roleEditSource, /automatic_generation_paused === true/);
  assert.match(roleEditSource, /avatarGenerationPaused \? "自动生成已暂停"/);
  assert.match(roleEditSource, /<T2Button onClick=\{\(\) => void handleGenerateAvatar\(\)\} disabled=\{generationBusy\}/);
  assert.match(roleEditSource, /generatingAvatar \? "后台处理中…" : "开始生成"/);
  assert.match(roleEditSource, /if \(!currentRole \|\| generationBusy \|\| submission\.current\) return/);
  assert.match(roleEditSource, /disabled=\{avatarBusy\}/);
  assert.match(roleEditSource, /useAvatarGenerationTasks/);
  assert.match(rolesSource, /useAvatarGenerationTasks/);
  assert.match(rolesSource, /isAvatarGenerating/);
  assert.match(rolesSource, /画像生成中/);
  assert.doesNotMatch(roleEditSource, /useState\(false\).*generatingAvatar/);
  assert.doesNotMatch(rolesSource, /pendingAvatarRoleIds/);
  assert.doesNotMatch(rolesSource, /avatarPending\s*=/);
});

test("broken role avatar images render the designed fallback and retry new urls", () => {
  assert.match(mediaSource, /useAuthenticatedAssetUrl\(assetReference, backendPath, accountId\)/);
  assert.match(rolesSource, /<RoleAvatarMedia assetReference=\{role\.portrait_url \|\| role\.avatar_url\}/);
  assert.match(roleEditSource, /<RoleAvatarMedia assetReference=\{currentRole\.portrait_url\}/);
  assert.match(roleEditSource, /<RoleAvatarMedia assetReference=\{roleAvatarUrl\}/);
  assert.doesNotMatch(roleEditSource, /resolveAssetUrl/);
  assert.match(mediaSource, /failedSrc === src/);
  assert.match(mediaSource, /onError=\{\(\) =>/);
  assert.match(mediaSource, /setFailedSrc\(src\)/);
  assert.match(mediaSource, /\[t2-avatar\]/);
  assert.match(mediaSource, /new URL\(src\)/);
  assert.match(rolesSource, /<RoleAvatarMedia/);
  assert.match(rolesSource, /fallback=\{/);
  assert.match(rolesSource, /role-gallery-monogram/);
  assert.doesNotMatch(rolesSource, /activeRoleInitial/);
});
