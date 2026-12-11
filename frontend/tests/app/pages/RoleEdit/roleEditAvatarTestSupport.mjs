import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { avatarTaskErrorMessage } from "../../../../app/lib/avatar-task-errors.ts";
import { downloadBasename } from "../../../../app/lib/download.ts";
import { checkImageUpload } from "../../../../app/lib/image-upload.ts";

const source = readFileSync(new URL("../../../../app/pages/RoleEdit/roleEditAvatarController.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

// These fixtures exercise header checks. The controller does not decode the pixels.
const imageHeaders = {
  "image/png": "89504e470d0a1a0a0000000d4948445200000140000001e0",
  "image/jpeg": "ffd8ffc000110801e0014003011100021101031101ffd9",
  "image/webp": "5249464612000000574542505650384c050000002f3fc17700",
};

// 执行完整控制器，仅替换 React 状态与外部 I/O；不启动浏览器或真实请求。
export function createController({ sourceUrl, mime = "image/png", roleName = "Alice", archivedAt = null, referenceRequest, originalUrl, originalAssetId, mediaRevision = 0, avatarTask, avatarTaskError = "", taskStateLoaded = true, assetRequest, avatarStart, uploadRequest, downloadRequest, enableEffects = false }) {
  const bytes = Uint8Array.from(Buffer.from(imageHeaders[mime] ?? "00017fff", "hex"));
  const blob = new Blob([bytes], { type: mime });
  const state = [];
  const refs = [];
  const requests = [];
  const uploads = [];
  const objects = [];
  const revoked = [];
  const downloads = [];
  let stateIndex = 0;
  let refIndex = 0;
  let roleId = 42;
  let owner = { live: true };
  let captureOwner = () => { const captured = owner; return () => captured.live; };
  let effectIndex = 0;
  const effects = [], pendingEffects = [];
  const refreshRoleMedia = async () => {};
  const dependencies = {
    react: {
      useCallback: (callback) => callback,
      useEffect: (callback, deps) => {
        if (!enableEffects) return;
        const index = effectIndex++;
        const old = effects[index];
        if (old && deps?.every((value, i) => Object.is(value, old.deps?.[i]))) return;
        pendingEffects.push(() => {
          old?.cleanup?.();
          effects[index] = { deps, cleanup: callback() };
        });
      },
      useRef: (initial) => refs[refIndex++] ??= { current: initial },
      useState: (initial) => {
        const index = stateIndex++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (value) => { state[index] = value; }];
      },
    },
    "~/stores": {
      useRoleStore: () => ({
        uploadRoleImages: async (...args) => {
          uploads.push(args);
          const requestOwner = owner;
          const receipt = uploadRequest ? await uploadRequest(...args) : {
            role_id: args[0], portrait_url: "/saved-portrait", avatar_url: "/saved-avatar",
            original_asset_id: args[3]?.originalAssetId ?? null, original_url: originalUrl ?? null,
            media_revision: mediaRevision + 1 };
          if (receipt && requestOwner.live && roleId === args[0]) {
            sourceUrl = receipt.portrait_url; originalUrl = receipt.original_url;
            originalAssetId = receipt.original_asset_id; mediaRevision = receipt.media_revision;
          }
          return receipt;
        },
        refreshRoleMedia,
        uploadRoleVisualReference: referenceRequest,
        deleteRoleVisualReference: referenceRequest,
        loadRole: () => assert.fail("recrop must not generate or reload a role"),
      }),
    },
    "~/stores/authStore": { useAuthStore: { getState: () => ({}) } },
    "~/lib/account-scope": { selectCurrentAuthSessionId: () => "isolated-test-session" },
    "~/lib/api/tasks": { taskCenterApi: { cancelAvatar: () => assert.fail("recrop must not cancel an avatar") } },
    "~/hooks/useAvatarGenerationTasks": {
      useAvatarGenerationTasks: () => ({
        taskByRole: new Map(avatarTask ? [[42, avatarTask]] : []),
        hasLoaded: taskStateLoaded,
        error: avatarTaskError,
        start: avatarStart || (() => assert.fail("recrop must not generate an image")),
        refresh: async () => [],
      }),
      isAvatarTaskActive: (task) => task?.state === "pending" || task?.state === "running",
    },
    "~/hooks/useUiRequestOwner": { useUiRequestOwner: () => captureOwner },
    "~/lib/runtime-config": { resolveAssetUrl: (url) => url },
    "~/lib/private-assets": {
      fetchAssetBlob: async (...args) => { requests.push(args); return assetRequest ? assetRequest(...args) : blob; },
    },
    "~/lib/api-error": { errorUserMessage: (error) => error.message },
    "~/lib/image-upload": { checkImageUpload },
    "~/lib/avatar-task-errors": { avatarTaskErrorMessage },
    "~/lib/download": {
      downloadBasename,
      downloadBlob: async (...args) => { downloads.push(args); await downloadRequest?.(...args); },
    },
  };
  const exports = {};
  new Function("require", "exports", "URL", "console", compiled)(
    (name) => {
      assert.ok(Object.hasOwn(dependencies, name), `unexpected dependency: ${name}`);
      return dependencies[name];
    },
    exports,
    {
      createObjectURL: (value) => {
        objects.push(value);
        return `blob:recrop-${objects.length}`;
      },
      revokeObjectURL: (url) => { revoked.push(url); },
    },
    { warn: () => {} },
  );
  const render = () => {
    stateIndex = 0;
    refIndex = 0; effectIndex = 0;
    const view = exports.useRoleEditAvatarController({
      runtime: { backendPath: "https://api.example.test", remoteReady: true },
      routeRoleId: roleId,
      currentRole: { role_id: roleId, role_name: roleName, archived_at: archivedAt, portrait_url: sourceUrl, original_url: originalUrl, original_asset_id: originalAssetId, media_revision: mediaRevision },
    });
    pendingEffects.splice(0).forEach(run => run());
    return view;
  };
  return { render, blob, bytes, requests, uploads, objects, revoked, downloads,
    changeRole: () => {
      owner.live = false; owner = { live: true }; roleId++;
      captureOwner = () => { const captured = owner; return () => captured.live; };
    },
    setTask: value => { avatarTask = value; },
    setTaskError: value => { avatarTaskError = value; },
    setCurrentMedia: media => {
      sourceUrl = media.portrait_url; originalUrl = media.original_url;
      originalAssetId = media.original_asset_id; mediaRevision = media.media_revision;
    },
  };
}

