/**
 * roleStore 视觉资源动作 —— 形象图上传与参考图管理。
 *
 * 职责：承载 uploadRoleImages（半身像 + 方形头像批量上传）、
 * uploadRoleVisualReference / deleteRoleVisualReference（参考图增删，
 * 按当前页面归属更新 currentRole、loadedSnapshot 及缓存）。
 *
 * 边界：会话作用域 /
 * 缓存键 / 缓存管理器等宿主能力以同名解构参数注入（helpers），
 * 本模块对主模块零依赖（无需 import roleStore）。
 */

import {
  roleApi,
  type RoleVisualReferencesResponse,
} from "~/lib/api";
import { errorUserMessage } from "~/lib/api-error";
import type { StoreApi } from "zustand";
import type { RoleState } from "../roleStore";

/** zustand setState 的类型别名。 */
export type RoleVisualSet = StoreApi<RoleState>["setState"];
/** zustand getState 的类型别名。 */
export type RoleVisualGet = StoreApi<RoleState>["getState"];

/** 视觉资源动作依赖的宿主能力（会话作用域 / 缓存键 / 缓存管理器）。 */
export type RoleVisualHelpers = {
  ensureRoleSessionScope: () => { key: string; generation: number } | null;
  roleSessionIsCurrent: (scope: { key: string; generation: number }) => boolean;
  getCacheKey: (roleId: number, sessionKey: string) => string;
  getRolesCacheKey: (sessionKey: string) => string;
  cacheManager: import("../utils").CacheManager;
  subscribe: StoreApi<RoleState>["subscribe"];
};

/**
 * 创建视觉资源动作集合，展开进 useRoleStore。
 * @param helpers 宿主的会话、缓存及页面订阅能力。
 * @param set zustand setState。
 * @param get zustand getState。
 */
export function createRoleVisualActions(
  {
    ensureRoleSessionScope,
    roleSessionIsCurrent,
    getCacheKey,
    getRolesCacheKey,
    cacheManager,
    subscribe,
  }: RoleVisualHelpers,
  set: RoleVisualSet,
  get: RoleVisualGet,
): Pick<RoleState, "refreshRoleMedia" | "uploadRoleImages" | "uploadRoleVisualReference" | "deleteRoleVisualReference"> {
  /** 角色或快照一旦切换，返回同一角色也不复用旧请求的页面归属。 */
  function trackView(roleId: number) {
    const snapshot = get().loadedSnapshot;
    const matches = () => get().currentRole?.role_id === roleId && get().loadedSnapshot === snapshot &&
      (!get().requestedRoleId || get().requestedRoleId === roleId);
    let owned = matches();
    const dispose = subscribe(() => { if (!matches()) owned = false; });
    return { current: () => owned && matches(), dispose };
  }

  /** 已提交的事实使对应角色缓存失效；只有原页面仍有效时才更新展示。 */
  function applyReferences(roleId: number, sessionKey: string, result: RoleVisualReferencesResponse, ownsView: () => boolean) {
    cacheManager.invalidate(getRolesCacheKey(sessionKey));
    cacheManager.invalidate(getCacheKey(roleId, sessionKey));
    if (!ownsView()) return;
    const { currentRole, loadedSnapshot } = get();
    const references = { visual_reference_urls: result.visual_reference_urls, visual_reference_evidence: result.visual_reference_evidence };
    const updatedRole = { ...currentRole!, ...references };
    const updatedSnapshot = loadedSnapshot ? { ...loadedSnapshot, ...references } : null;
    cacheManager.set(getCacheKey(roleId, sessionKey), updatedRole, 3 * 60 * 1000);
    set({ currentRole: updatedRole, loadedSnapshot: updatedSnapshot, notice: "参考图已更新" });
  }

  return {
      refreshRoleMedia: async (roleId) => {
        const scope = ensureRoleSessionScope();
        if (!scope) return;
        const view = trackView(roleId);
        cacheManager.invalidate(getRolesCacheKey(scope.key));
        cacheManager.invalidate(getCacheKey(roleId, scope.key));
        try {
          const result = await roleApi.fetchDetail(roleId);
          if (!roleSessionIsCurrent(scope)) return;
          cacheManager.invalidate(getCacheKey(roleId, scope.key));
          if (!view.current()) return;
          const { currentRole, loadedSnapshot } = get();
          if ((currentRole?.media_revision ?? 0) > (result.media_revision ?? 0)) return;
          const media = { portrait_url: result.portrait_url, avatar_url: result.avatar_url,
            media_revision: result.media_revision, original_url: result.original_url, original_asset_id: result.original_asset_id };
          const updatedRole = { ...currentRole!, ...media };
          cacheManager.set(getCacheKey(roleId, scope.key), updatedRole, 3 * 60 * 1000);
          set({ currentRole: updatedRole, loadedSnapshot: loadedSnapshot ? { ...loadedSnapshot, ...media } : null });
          void get().loadRoles();
        } finally { view.dispose(); }
      },
      // 同时上传角色半身像和方形头像
      uploadRoleImages: async (roleId, portraitFile, avatarFile, options) => {
        const requestScope = ensureRoleSessionScope();
        if (!requestScope) throw new Error("登录会话尚未就绪");
        const view = trackView(roleId);
        if (view.current()) set({ notice: "" });
        try {
          const result = await roleApi.uploadImages(roleId, portraitFile, avatarFile, undefined, options);
          if (!roleSessionIsCurrent(requestScope)) return;
          cacheManager.invalidate(getRolesCacheKey(requestScope.key));
          cacheManager.invalidate(getCacheKey(roleId, requestScope.key));
          if (!view.current()) return result;
          const { currentRole, loadedSnapshot } = get();
          const media = { portrait_url: result.portrait_url, avatar_url: result.avatar_url, media_revision: result.media_revision,
            original_url: result.original_url, original_asset_id: result.original_asset_id };
          const updatedRole = { ...currentRole!, ...media };
          set({ currentRole: updatedRole, loadedSnapshot: loadedSnapshot ? { ...loadedSnapshot, ...media } : null,
                notice: "半身像与头像已更新" });
          cacheManager.set(getCacheKey(roleId, requestScope.key), updatedRole, 3 * 60 * 1000);
          await get().loadRoles(roleId);
          return result;
        } catch (err) {
          if (roleSessionIsCurrent(requestScope) && view.current()) set({
            error: { message: errorUserMessage(err, "头像上传失败"), timestamp: Date.now() },
          });
          throw err;
        } finally { view.dispose(); }
      },

      uploadRoleVisualReference: async (roleId: number, file: File) => {
        const requestScope = ensureRoleSessionScope();
        if (!requestScope) throw new Error("登录会话尚未就绪");
        const view = trackView(roleId);
        if (view.current()) set({ notice: "" });
        try {
          const result = await roleApi.uploadVisualReference(roleId, file);
          if (!roleSessionIsCurrent(requestScope)) throw new Error("登录会话已变更");
          applyReferences(roleId, requestScope.key, result, view.current);
          return result;
        } catch (err) {
          if (!roleSessionIsCurrent(requestScope) || !view.current()) throw err;
          set({
            error: {
              message: errorUserMessage(err, "参考图上传失败"),
              timestamp: Date.now(),
            },
          });
          throw err;
        } finally { view.dispose(); }
      },

      deleteRoleVisualReference: async (roleId: number, url: string) => {
        const requestScope = ensureRoleSessionScope();
        if (!requestScope) throw new Error("登录会话尚未就绪");
        const view = trackView(roleId);
        if (view.current()) set({ notice: "" });
        try {
          const result = await roleApi.deleteVisualReference(roleId, url);
          if (!roleSessionIsCurrent(requestScope)) throw new Error("登录会话已变更");
          applyReferences(roleId, requestScope.key, result, view.current);
          return result;
        } catch (err) {
          if (!roleSessionIsCurrent(requestScope) || !view.current()) throw err;
          set({
            error: {
              message: errorUserMessage(err, "参考图删除失败"),
              timestamp: Date.now(),
            },
          });
          throw err;
        } finally { view.dispose(); }
      },
  };
}
