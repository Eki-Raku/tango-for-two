import { invoke } from "@tauri-apps/api/core";
import { normalizeBackendScope } from "~/lib/runtime-config-core";
import { ApiError } from "~/lib/api-error";
import { assertNativeIdentityUnchanged, awaitNativeIdentity } from "./transport";

/** Dispatches only the explicitly named native role operations. */
export async function localRoleOperation<T>(
  operation: string,
  body: unknown,
  backendPath: string,
  sessionId: string,
  signal?: AbortSignal,
): Promise<T> {
  const backendScope = normalizeBackendScope(backendPath);
  const identity = await awaitNativeIdentity({ backendScope, sessionId, signal });
  const result = await invoke<T>("local_role_operation", { operation, body, identity }).catch(async (error: unknown) => {
    await assertNativeIdentityUnchanged(identity, backendScope, sessionId, signal);
    if (error === "DEVELOPER_SETTINGS_CHANGED") {
      throw new ApiError({ errorCode: "DEVELOPER_SETTINGS_CHANGED", httpStatus: 409, userMessage: "开发设置已在其他设备更新，请重新打开面板" });
    }
    if (error === "COGNITION_CHANGED") {
      throw new ApiError({ errorCode: "COGNITION_CHANGED", httpStatus: 409, userMessage: "角色的了解已在其他设备更新，请刷新后重试" });
    }
    if (operation === "set_role_images" && error === "ROLE_MEDIA_CHANGED") {
      throw new ApiError({ errorCode: "ROLE_MEDIA_CHANGED", httpStatus: 409, userMessage: "图片已由其他操作更新，选区仍保留。请重新打开原图确认后再保存" });
    }
    if (operation === "save_role" && error === "ROLE_PROFILE_CHANGED") {
      throw new ApiError({ errorCode: "ROLE_PROFILE_CHANGED", httpStatus: 409, userMessage: "角色资料已更新，请重新读取" });
    }
    throw error;
  });
  await assertNativeIdentityUnchanged(identity, backendScope, sessionId, signal);
  return result;
}

const fixedRoleOperations = new Map([
  ["PUT /relationship/intimacy", "enable_relationship_intimacy"],
  ["POST /relationship/cognition/correct", "correct_cognition"],
  ["POST /relationship/cognition/forget", "forget_cognition"],
  ["POST /relationship/cognition/hypotheses/confirm", "confirm_cognition_hypothesis"],
  ["POST /relationship/lifecycle/preview", "lifecycle_preview"],
  ["POST /relationship/lifecycle/execute", "lifecycle_execute"],
  ["POST /role/detail", "role_config"],
  ["POST /role/save", "save_role"],
  ["POST /role/delete", "delete_role"],
  ["POST /role/delete/prepare", "prepare_role_deletion"],
  ["POST /role/delete/cancel", "cancel_role_deletion"],
  ["POST /role/avatar/delete", "delete_role_images"],
  ["POST /role/visual-reference/delete", "remove_role_reference"],
  ["POST /chat/read-cursor", "advance_read_cursor"],
]);

export function resolveLocalRoleRequest(method: string, path: string, body: unknown) {
  const write = fixedRoleOperations.get(`${method} ${path}`);
  if (write) return { operation: write, body };
  if (method === "GET") {
    const [route, query] = path.split("?");
    if (route === "/relationship/cognition") return { operation: "relationship_cognition", body: {
      role_id: Number(new URLSearchParams(query).get("role_id")),
    } };
    if (route === "/relationship/cognition/history") {
      const parameters = new URLSearchParams(query);
      return { operation: "relationship_cognition_history", body: {
        role_id: Number(parameters.get("role_id")),
        limit: Number(parameters.get("limit") || 40),
      } };
    }
    if (route === "/relationship/policy") return { operation: "relationship_overview", body: {
      role_id: Number(new URLSearchParams(query).get("role_id")), policy: true,
    } };
    const bond = /^\/character\/([1-9]\d*)\/bond$/.exec(route);
    if (bond) return { operation: "relationship_overview", body: { role_id: Number(bond[1]) } };
  }
  const developer = /^\/(character|role)\/([1-9]\d*)\/(relationship|personality)-debug$/.exec(path);
  if (developer && (method === "GET" || method === "PUT")) {
    return { operation: "shared_developer", body: {
      role_id: Number(developer[2]), section: developer[3],
      update: method === "PUT" ? body : null,
    } };
  }
  const undoCognition = /^\/relationship\/cognition\/audit\/([^/]+)\/undo$/.exec(path);
  if (method === "POST" && undoCognition) {
    return { operation: "undo_cognition_action", body: {
      ...body as Record<string, unknown>,
      action_id: decodeURIComponent(undoCognition[1]),
    } };
  }
  const card = /^\/role\/(\d+)\/card$/.exec(path);
  if (method === "GET" && card) return { operation: "export_card", body: { role_id: Number(card[1]) } };

  const roleStickers = /^\/role\/(\d+)\/stickers(?:\/(order|\d+))?$/.exec(path);
  const userSticker = /^\/user\/stickers(?:\/(\d+))?$/.exec(path);
  if (!roleStickers && !userSticker) return null;

  const role_id = roleStickers ? Number(roleStickers[1]) : null;
  const item = roleStickers?.[2] ?? userSticker?.[1];
  if (method === "GET" && !item) return { operation: "list_stickers", body: { role_id } };
  if (method === "DELETE" && item && item !== "order") {
    return { operation: "delete_sticker", body: { role_id, sticker_id: Number(item) } };
  }
  if (method === "PUT" && userSticker?.[1]) {
    return { operation: "rename_sticker", body: { sticker_id: Number(item), label: (body as { label?: string } | undefined)?.label } };
  }
  if (method === "PUT" && item === "order") {
    return { operation: "reorder_role_stickers", body: { role_id, sticker_ids: (body as { sticker_ids?: number[] } | undefined)?.sticker_ids } };
  }
  return null;
}

export async function resolveLocalRoleUpload(path: string, form: FormData) {
  if (path === "/role/cards/preview" || path === "/role/cards/import") {
    const file = form.get("file");
    if (!(file instanceof File) || file.size > 22 * 1024 * 1024) {
      throw new Error("角色卡文件不可用或超过 22 MiB");
    }
    return { operation: path.endsWith("/preview") ? "preview_card" : "import_card", body: {
      name: file.name, content: await fileAsBase64(file),
      action: form.get("action"), target_revision: form.get("target_revision"),
      operation_id: form.get("operation_id"),
    } };
  }
  if (path === "/role/visual-reference") {
    const image = form.get("reference_file");
    if (!(image instanceof File) || image.size > 5 * 1024 * 1024) {
      throw new Error("参考图不可用或超过 5 MiB");
    }
    return { operation: "add_role_reference", body: {
      role_id: Number(form.get("role_id")), name: image.name, content: await fileAsBase64(image),
    } };
  }
  if (path === "/role/avatar") {
    const portrait = form.get("portrait_file");
    const avatar = form.get("avatar_file");
    if (!(portrait instanceof File) || !(avatar instanceof File)
      || portrait.size > 12 * 1024 * 1024 || avatar.size > 12 * 1024 * 1024) {
      throw new Error("角色图片文件不可用或超过 12 MiB");
    }
    const original = form.get("original_file");
    if (original !== null && (!(original instanceof File) || original.size > 16 * 1024 * 1024)) {
      throw new Error("原图不可用或超过 16 MiB");
    }
    const [portraitContent, avatarContent, originalContent] = await Promise.all([
      fileAsBase64(portrait), fileAsBase64(avatar), original instanceof File ? fileAsBase64(original) : null,
    ]);
    const revision = form.get("media_revision");
    return { operation: "set_role_images", body: {
      role_id: Number(form.get("role_id")),
      media_revision: revision === null ? null : Number(revision),
      original_asset_id: form.get("original_asset_id"),
      operation_id: form.get("operation_id"),
      original: originalContent,
      portrait: { name: portrait.name, content: portraitContent },
      avatar: { name: avatar.name, content: avatarContent },
    } };
  }
  const role = /^\/role\/(\d+)\/stickers$/.exec(path);
  if (!role && path !== "/user/stickers") return null;
  const sticker = form.get("sticker");
  if (!(sticker instanceof File) || sticker.size > 5 * 1024 * 1024) {
    throw new Error("表情文件不可用或超过 5 MiB");
  }
  const content = await fileAsBase64(sticker);
  return { operation: "upload_sticker", body: { role_id: role ? Number(role[1]) : null, name: sticker.name, content } };
}

export function fileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("无法读取本机文件"));
    reader.onload = () => {
      if (typeof reader.result !== "string") return reject(new Error("无法读取本机文件"));
      resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
}
