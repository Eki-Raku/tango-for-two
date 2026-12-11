import assert from "node:assert/strict";
import test from "node:test";
import { createController } from "./roleEditAvatarTestSupport.mjs";

const urls = [
  "/public-assets/00000000-0000-0000-0000-000000000001",
  "https://assets.example.test/public-assets/00000000-0000-0000-0000-000000000001",
  "/api/assets/00000000-0000-0000-0000-000000000001?download=1",
  "/uploads/legacy.jpeg?filename=misleading.gif",
  "/uploads/incorrect.gif",
];

test("archived role keeps media read-only without generation, upload or recrop requests", async () => {
  const fixture = createController({ sourceUrl: "/saved-portrait", archivedAt: "2026-10-28T00:00:00Z" });
  const controller = fixture.render();
  assert.equal(controller.roleEditingLocked, true);
  await controller.handleGenerateAvatar();
  await controller.handleRecropAvatar();
  controller.captureAvatarSelectionOwner();
  await controller.handleAvatarFileSelected(new File([fixture.blob], "manual.png", { type: "image/png" }));
  await assert.rejects(controller.handleUploadRoleReference(new File(["synthetic"], "reference.png")), /只读/);
  await controller.handleDeleteRoleReference("/saved-reference");
  assert.equal(fixture.render().cropState, null);
  assert.deepEqual(fixture.requests, []);
  assert.deepEqual(fixture.uploads, []);
});

test("paused durable queue disables automatic actions and locks original recrop", async () => {
  const fixture = createController({ originalUrl: "/api/assets/original", originalAssetId: "original", sourceUrl: "/public-assets/p",
    avatarTask: { task_id: "paused", state: "pending", phase: "queued", automatic_generation_paused: true } });
  const view = fixture.render();
  assert.equal(view.generationBusy, true);
  assert.equal(view.avatarBusy, true);
  assert.match(view.avatarStatus, /任务和图片保留/);
  await view.handleGenerateAvatar(); // the default stub fails if called
  await fixture.render().handleRecropAvatar();
  assert.equal(fixture.render().cropState, null);
  fixture.render().handleCropCancel();
  assert.equal(fixture.uploads.length, 0);
});

test("paused submit shows the server recovery message and releases manual actions", async () => {
  const message = "头像自动生成暂时关闭，请稍后重试；已有任务和图片已保留，仍可手动上传或从原图调整";
  const fixture = createController({ sourceUrl: "/public-assets/p", avatarStart: async () => { throw new Error(message); } });
  await fixture.render().handleGenerateAvatar();
  assert.equal(fixture.render().avatarError, message);
  assert.equal(fixture.render().avatarBusy, false);
  assert.equal(fixture.render().cropState, null);
  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.uploads.length, 0);
});

for (const [mime, extension] of [["image/png", "png"], ["image/jpeg", "jpg"], ["image/webp", "webp"]]) {
  test(`recrop reuploads ${mime} with a matching filename, independent of the asset URL`, async () => {
    for (const sourceUrl of urls) {
      const fixture = createController({ sourceUrl, mime });
      await fixture.render().handleRecropAvatar();
      const controller = fixture.render();
      const crop = controller.cropState;
      assert.equal(controller.uploadingAvatar, false);
      assert.equal(controller.avatarError, "");
      assert.equal(crop.phase, "avatar");
      assert.equal(crop.portraitFile.name, `Alice-portrait.${extension}`);
      assert.equal(crop.fileName, `Alice-avatar-source.${extension}`);
      assert.equal(crop.portraitFile.type, mime);
      assert.deepEqual(new Uint8Array(await crop.portraitFile.arrayBuffer()), fixture.bytes);
      assert.equal(fixture.requests.length, 1);
      assert.equal(fixture.requests[0][0], sourceUrl);
      assert.equal(fixture.requests[0][1], "https://api.example.test");
      assert.equal(fixture.objects[0], fixture.blob);
      assert.equal(fixture.uploads.length, 0);

      const avatar = new File(["cropped-avatar"], "Alice-avatar-source.jpg", { type: "image/jpeg" });
      await controller.handleCropConfirm(avatar);
      assert.equal(fixture.uploads.length, 1);
      const [roleId, portrait, uploadedAvatar] = fixture.uploads[0];
      assert.equal(roleId, 42);
      assert.equal(portrait, crop.portraitFile);
      assert.equal(uploadedAvatar, avatar);
      const form = new FormData();
      form.append("portrait", portrait);
      form.append("avatar", uploadedAvatar);
      assert.equal(form.get("portrait").name, `Alice-portrait.${extension}`);
      assert.equal(form.get("portrait").type, mime);
      assert.equal(fixture.render().cropState, null);
      assert.equal(fixture.render().uploadingAvatar, false);
      assert.deepEqual(fixture.revoked, [crop.imageSrc]);
    }
  });
}

test("unsupported or missing Blob MIME never becomes a PNG upload", async () => {
  for (const mime of ["", "image/gif", "image/svg+xml", "application/octet-stream", "text/html"]) {
    const fixture = createController({ sourceUrl: "/public-assets/asset.png", mime });
    await fixture.render().handleRecropAvatar();
    const controller = fixture.render();
    assert.equal(controller.cropState, null);
    assert.equal(controller.uploadingAvatar, false);
    assert.match(controller.avatarError, /图片.*；请重试载入原图/);
    assert.equal(fixture.objects.length, 0);
    assert.equal(fixture.uploads.length, 0);
  }
});

test("recrop filenames remove path characters and retain a nonempty basename", async () => {
  for (const roleName of [" Alice/portrait\\:*?\"<>| ", "", "   "]) {
    const fixture = createController({ sourceUrl: urls[0], roleName });
    await fixture.render().handleRecropAvatar();
    const crop = fixture.render().cropState;
    for (const name of [crop.portraitFile.name, crop.fileName]) {
      assert.doesNotMatch(name, /[\\/:*?"<>|]/);
      assert.equal(name, name.trim());
      assert.match(name, /^.+\.png$/);
    }
    if (!roleName.trim()) assert.equal(crop.portraitFile.name, "role-portrait.png");
    fixture.render().handleCropCancel();
  }
});

test("canceling recrop releases the temporary image without uploading", async () => {
  const fixture = createController({ sourceUrl: urls[0] });
  await fixture.render().handleRecropAvatar();
  const controller = fixture.render();
  const { imageSrc } = controller.cropState;
  controller.handleCropCancel();
  assert.equal(fixture.render().cropState, null);
  assert.equal(fixture.uploads.length, 0);
  assert.deepEqual(fixture.revoked, [imageSrc]);
});

for (const action of ["handleUploadRoleReference", "handleDeleteRoleReference"]) {
  for (const outcome of ["success", "failure"]) {
    test(`${action}: old ${outcome} cannot overwrite new reference feedback or busy state`, async () => {
      const requests = [];
      const fixture = createController({ sourceUrl: "/synthetic", referenceRequest: () => new Promise((resolve, reject) => requests.push({ resolve, reject })) });
      const argument = action === "handleUploadRoleReference" ? new File(["synthetic"], "reference.png") : "/synthetic-reference";
      const old = fixture.render()[action](argument);
      const oldSettled = old.then(() => null, error => error);
      fixture.changeRole();
      const current = fixture.render()[action](argument);
      assert.equal(fixture.render().avatarBusy, true);
      if (outcome === "success") requests[0].resolve({ visual_reference_urls: ["/old-success"] });
      else requests[0].reject(new Error("旧角色参考图失败"));
      await oldSettled;
      assert.equal(fixture.render().avatarBusy, true, "旧请求不能释放新角色忙态");
      assert.equal(fixture.render().avatarError, "");
      requests[1].resolve({ visual_reference_urls: ["/current-success"] });
      await current;
      assert.equal(fixture.render().avatarBusy, false);
      assert.equal(fixture.render().avatarError, "");
    });
  }
}


test("optional original recrop retains raw source across both slots and captured CAS", async () => {
  const fixture = createController({ sourceUrl: "/public-assets/derived", originalUrl: "/api/assets/original", originalAssetId: "original-id", mediaRevision: 7 });
  await fixture.render().handleRecropAvatar();
  const raw = fixture.render().cropState.imageSrc;
  assert.equal(fixture.render().cropState.phase, "portrait");
  assert.equal(fixture.requests[0][0], "/api/assets/original");
  const portrait = new File(["p"], "portrait.jpg", { type: "image/jpeg" });
  await fixture.render().handleCropConfirm(portrait);
  assert.equal(fixture.render().cropState.phase, "avatar");
  assert.equal(fixture.render().cropState.imageSrc, raw);
  await fixture.render().handleCropConfirm(new File(["a"], "avatar.jpg", { type: "image/jpeg" }));
  assert.equal(fixture.uploads.length, 1);
  assert.equal(fixture.uploads[0][3].mediaRevision, 7);
  assert.equal(fixture.uploads[0][3].originalAssetId, "original-id");
  assert.ok(fixture.uploads[0][3].operationId);
});

test("file chooser captures role and revision before selection; role ABA expires choice", async () => {
  const fixture = createController({ sourceUrl: "/public-assets/derived", mediaRevision: 7 });
  const isCurrent = fixture.render().captureAvatarSelectionOwner();
  fixture.changeRole();
  assert.equal(isCurrent(), false);
  await fixture.render().handleAvatarFileSelected(new File([fixture.blob], "selected.png", { type: "image/png" }));
  assert.equal(fixture.render().cropState, null);
  assert.equal(fixture.objects.length, 0);
});

test("unreadable saved original reports download error without substituting or uploading an image", async () => {
  const fixture = createController({ sourceUrl: "/public-assets/old-portrait", originalUrl: "/api/assets/registered-original",
    assetRequest: async () => { throw new Error("私有图片无权读取"); } });
  await fixture.render().handleRecropAvatar();
  assert.deepEqual(fixture.requests, [["/api/assets/registered-original", "https://api.example.test"]]);
  assert.equal(fixture.render().cropState, null);
  assert.equal(fixture.render().avatarError, "私有图片无权读取；请重试载入原图");
  assert.equal(fixture.uploads.length, 0);
});

test("generation in flight rejects repeated clicks and preserves the concrete failure for retry", async () => {
  let reject;
  const starts = [];
  const fixture = createController({ sourceUrl: "/public-assets/current", avatarStart: id => {
    starts.push(id);
    return new Promise((_resolve, rejectRequest) => { reject = rejectRequest; });
  } });
  const first = fixture.render().handleGenerateAvatar();
  assert.equal(fixture.render().uploadingAvatar, true);
  assert.equal(fixture.render().generationBusy, true);
  await fixture.render().handleGenerateAvatar();
  assert.deepEqual(starts, [42], "second click cannot enqueue another task");
  reject(new Error("合成参考图不可读，请重新上传"));
  await first;
  assert.equal(fixture.render().avatarError, "合成参考图不可读，请重新上传");
  assert.equal(fixture.render().generationBusy, false);
  assert.equal(fixture.render().uploadingAvatar, false);
  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.uploads.length, 0);
});

for (const [state, phase, status] of [
  ["pending", "queued", "头像任务已排队"],
  ["running", "cropping", "正在自动裁剪"],
  ["running", "verifying", "正在确认应用结果"],
]) {
  test(`active ${phase} task guards generation and blocks manual replacement`, async () => {
    const starts = [];
    const fixture = createController({ sourceUrl: "/public-assets/current",
      avatarTask: { task_id: "synthetic-active", role_id: 42, state, phase },
      avatarStart: async id => starts.push(id) });
    assert.equal(fixture.render().avatarStatus, status);
    assert.equal(fixture.render().generationBusy, true);
    assert.equal(fixture.render().avatarBusy, true, "active generation locks manual replacement");
    await fixture.render().handleGenerateAvatar();
    assert.deepEqual(starts, []);
    fixture.render().captureAvatarSelectionOwner();
    await fixture.render().handleAvatarFileSelected(new File([fixture.blob], "manual.png", { type: "image/png" }));
    assert.equal(fixture.render().cropState, null);
    assert.equal(fixture.render().avatarBusy, true);
    fixture.render().handleCropCancel();
    assert.equal(fixture.render().cropState, null);
    assert.equal(fixture.uploads.length, 0);
  });
}

test("a failed generation keeps its error and allows recropping the previously saved image", async () => {
  const fixture = createController({ sourceUrl: "/public-assets/current",
    originalUrl: "/api/assets/synthetic-original", originalAssetId: "synthetic-original-id", avatarTask: {
    task_id: "synthetic-failed", role_id: 42, state: "failed", phase: "not_applied",
    error_message: "合成裁剪存储失败，旧头像保留",
  } });
  assert.equal(fixture.render().avatarStatus, "合成裁剪存储失败，旧头像保留");
  assert.equal(fixture.render().cropState, null);
  assert.deepEqual(fixture.requests, [], "failed task does not automatically fetch an original or open cropper");
  await fixture.render().handleRecropAvatar();
  assert.deepEqual(fixture.requests, [["/api/assets/synthetic-original", "https://api.example.test"]]);
  assert.equal(fixture.render().cropState.phase, "portrait");
  assert.equal(fixture.render().cropState.originalAssetId, "synthetic-original-id");
  fixture.render().handleCropCancel();
  assert.equal(fixture.uploads.length, 0);
});
