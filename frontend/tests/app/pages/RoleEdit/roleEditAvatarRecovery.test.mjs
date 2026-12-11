import assert from "node:assert/strict";
import test from "node:test";
import { createController } from "./roleEditAvatarTestSupport.mjs";
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
};

test("保存立绘沿用图片类型，在系统写文件失败时保留错误并可重试", async () => {
  let fail = true;
  const fixture = createController({ sourceUrl: "/portrait", mime: "image/webp", roleName: "角色/名字",
    downloadRequest: async () => { if (fail) throw new Error("磁盘暂不可写"); },
  });
  await fixture.render().handleDownloadRoleImage();
  assert.match(fixture.render().avatarError, /磁盘暂不可写/);
  fail = false;
  await fixture.render().handleDownloadRoleImage();
  assert.equal(fixture.render().avatarError, "");
  assert.equal(fixture.downloads.length, 2);
  for (const [blob, name, isCurrent] of fixture.downloads) {
    assert.equal(blob, fixture.blob);
    assert.equal(name, "角色_名字-portrait.webp");
    assert.equal(isCurrent(), true);
  }
});

test("original loading is visible and blocks repeated clicks even before React rerenders", async () => {
  const download = deferred();
  const fixture = createController({ sourceUrl: "/portrait", originalUrl: "/original", assetRequest: () => download.promise });
  const initial = fixture.render();
  const pending = initial.handleRecropAvatar();
  await initial.handleRecropAvatar();
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.render().loadingAvatarSource, true);
  assert.equal(fixture.render().uploadingAvatar, false);
  assert.equal(fixture.render().avatarBusy, true);
  assert.match(fixture.render().avatarStatus, /正在载入原图/);
  download.resolve(fixture.blob);
  await pending;
  assert.equal(fixture.render().loadingAvatarSource, false);
  assert.equal(fixture.render().cropState.phase, "portrait");
  assert.equal(fixture.objects.length, 1);
});

test("failed download preserves the error and releases loading so the user can retry", async () => {
  let fail = true;
  const fixture = createController({ sourceUrl: "/portrait", assetRequest: async () => {
    if (fail) throw new Error("原图暂时无法读取");
    return fixture.blob;
  } });
  await fixture.render().handleRecropAvatar();
  assert.equal(fixture.render().loadingAvatarSource, false);
  assert.equal(fixture.render().avatarBusy, false);
  assert.match(fixture.render().avatarError, /原图暂时无法读取.*请重试载入原图/);
  assert.equal(fixture.objects.length, 0);
  fail = false;
  await fixture.render().handleRecropAvatar();
  assert.equal(fixture.render().avatarError, "");
  assert.equal(fixture.render().cropState.phase, "avatar");
});

for (const outcome of ["success", "failure"]) {
  test(`late original ${outcome} cannot open a cropper or release another owner's loading`, async () => {
    const downloads = [deferred(), deferred()];
    let index = 0;
    const fixture = createController({ sourceUrl: "/portrait", enableEffects: true, assetRequest: () => downloads[index++].promise });
    const old = fixture.render().handleRecropAvatar();
    fixture.changeRole(); fixture.render();
    const current = fixture.render().handleRecropAvatar();
    if (outcome === "success") downloads[0].resolve(fixture.blob);
    else downloads[0].reject(new Error("旧角色下载失败"));
    await old;
    assert.equal(fixture.render().loadingAvatarSource, true);
    assert.equal(fixture.render().cropState, null);
    assert.equal(fixture.render().avatarError, "");
    assert.equal(fixture.objects.length, 0);
    downloads[1].resolve(fixture.blob);
    await current;
    assert.equal(fixture.render().cropState.roleId, 43);
    assert.equal(fixture.render().loadingAvatarSource, false);
  });
}

test("failed manual upload preserves crop choices", async () => {
  const fixture = createController({ sourceUrl: "/portrait", originalAssetId: "original-one", originalUrl: "/api/assets/original-one", uploadRequest: async () => { throw new Error("双图未保存"); } });
  await fixture.render().handleRecropAvatar();
  await fixture.render().handleCropConfirm(new File(["portrait"], "portrait.png"));
  const crop = fixture.render().cropState;
  await fixture.render().handleCropConfirm(new File(["avatar"], "avatar.png"));
  assert.equal(fixture.render().cropState.phase, "avatar");
  assert.equal(fixture.render().cropState, crop);
  assert.deepEqual(fixture.revoked, []);
  assert.equal(fixture.render().avatarError, "双图未保存");
});

test("retrying a lost manual-save response resyncs when another original is now current", async () => {
  let attempts = 0;
  const fixture = createController({ sourceUrl: "/portrait", originalAssetId: "original-one", originalUrl: "/api/assets/original-one", uploadRequest: async () => {
    if (++attempts === 1) throw new Error("保存响应暂未收到");
    return { role_id: 42, original_asset_id: "later-original", original_url: "/api/assets/later-original",
      portrait_url: "/later-portrait", avatar_url: "/later-avatar", media_revision: 2 };
  } });
  await fixture.render().handleRecropAvatar();
  await fixture.render().handleCropConfirm(new File(["portrait"], "portrait.png"));
  const crop = fixture.render().cropState;
  const avatar = new File(["avatar"], "avatar.png");
  await fixture.render().handleCropConfirm(avatar);
  assert.equal(fixture.render().cropState, crop);
  await fixture.render().handleCropConfirm(avatar);

  assert.equal(fixture.uploads.length, 2);
  assert.equal(fixture.uploads[0][3].operationId, fixture.uploads[1][3].operationId);
  assert.equal(fixture.uploads[1][3].originalAssetId, "original-one");
  assert.equal(fixture.render().cropState, null);
  assert.equal(fixture.render().uploadingAvatar, false);
  assert.equal(fixture.render().avatarError, "头像已在其他操作中更新，已同步当前图片；请重新打开裁剪确认");
  assert.deepEqual(fixture.revoked, [crop.imageSrc]);

  await fixture.render().handleRecropAvatar();
  assert.equal(fixture.render().cropState.originalAssetId, "later-original");
  assert.equal(fixture.render().cropState.phase, "portrait");
  assert.notEqual(fixture.render().cropState.operationId, crop.operationId);
  assert.equal(fixture.render().avatarError, "");
});

test("a discarded upload receipt preserves crop choices", async () => {
  const fixture = createController({ sourceUrl: "/portrait", originalAssetId: "original-one", originalUrl: "/api/assets/original-one", uploadRequest: async () => undefined });
  await fixture.render().handleRecropAvatar();
  await fixture.render().handleCropConfirm(new File(["portrait"], "portrait.png"));
  const crop = fixture.render().cropState;
  await fixture.render().handleCropConfirm(new File(["avatar"], "avatar.png"));
  assert.equal(fixture.render().cropState, crop);
  assert.equal(fixture.render().uploadingAvatar, false);
  assert.deepEqual(fixture.revoked, []);
});
