import { downloadBasename, downloadBlob } from "~/lib/download";
/** 后台任务只监听状态；上传与自愿重裁复用 P2 归属围栏和双阶段 cropper。 */
import { useEffect, useRef, useState } from "react";
import { useRoleStore } from "~/stores";
import { useAuthStore } from "~/stores/authStore";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { taskCenterApi } from "~/lib/api/tasks";
import { isAvatarTaskActive, useAvatarGenerationTasks } from "~/hooks/useAvatarGenerationTasks";
import { fetchAssetBlob } from "~/lib/private-assets";
import { errorUserMessage } from "~/lib/api-error";
import { checkImageUpload } from "~/lib/image-upload";
import { avatarTaskErrorMessage } from "~/lib/avatar-task-errors";
import type { AppearanceReferenceItem } from "~/components/role/appearanceReferencePackModel";
import type { RoleDetail } from "~/lib/api";
import type { RoleImageCropState } from "./roleEditDomain";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";

export interface RoleEditAvatarControllerParams {
  runtime: { backendPath: string; remoteReady: boolean };
  routeRoleId: number;
  currentRole: RoleDetail | null;
}

export function useRoleEditAvatarController({ runtime, routeRoleId, currentRole }: RoleEditAvatarControllerParams) {
  const archived = Boolean(currentRole?.archived_at);
  const captureReferenceOwner = useUiRequestOwner(routeRoleId, runtime.backendPath, runtime.remoteReady && !archived);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [loadingAvatarSource, setLoadingAvatarSource] = useState(false);
  const sourceRequest = useRef<{ isCurrent: () => boolean } | null>(null);
  const [avatarError, setAvatarError] = useState("");
  const [referenceBusy, setReferenceBusy] = useState(false);
  const [cropState, setCropState] = useState<RoleImageCropState | null>(null);
  const selectionContext = useRef<Partial<RoleImageCropState>>({});
  const refreshedTasks = useRef(new Set<string>());
  const submission = useRef(false);
  const savingCrop = useRef<RoleImageCropState | null>(null);
  const [cancellingAvatar, setCancellingAvatar] = useState(false);
  const [submittingGeneration, setSubmittingGeneration] = useState(false);
  const { taskByRole, hasLoaded: taskStateLoaded, error: avatarTaskLoadError, start: startAvatarGeneration, refresh } = useAvatarGenerationTasks({
    enabled: runtime.remoteReady && routeRoleId > 0, roleId: routeRoleId, backendPath: runtime.backendPath,
  });
  const avatarTask = taskByRole.get(routeRoleId);
  const generatingAvatar = isAvatarTaskActive(avatarTask);
  const avatarGenerationPaused = avatarTask?.automatic_generation_paused === true;
  const roleEditingLocked = archived || !taskStateLoaded || generatingAvatar || submittingGeneration;
  const avatarBusy = roleEditingLocked || loadingAvatarSource || uploadingAvatar || referenceBusy || cropState !== null;
  const generationBusy = avatarGenerationPaused || generatingAvatar || avatarBusy;
  const { uploadRoleImages, uploadRoleVisualReference, deleteRoleVisualReference, refreshRoleMedia } = useRoleStore();
  const avatarStatus = submittingGeneration ? "正在提交生成任务" : !taskStateLoaded ? (avatarTaskLoadError ? "暂时无法确认任务状态" : "正在确认任务状态") : loadingAvatarSource ? "正在载入原图，载入完成后可裁剪…" : avatarGenerationPaused && generatingAvatar ? "自动生成已暂停，任务和图片保留，恢复后继续" : generatingAvatar
    ? avatarTaskLoadError ? "任务状态暂未同步；后台任务不会因离开页面取消"
      : ({ queued: "头像任务已排队", generating: "正在生成头像", saving: "正在保存原图", cropping: "正在自动裁剪", applying: "正在应用头像", verifying: "正在确认应用结果", preparing: "正在准备参考图", done: "正在确认结果", not_applied: "结果未应用", cancel_sync: "", cancel_sent: "", cancel_unsent: "" }[avatarTask?.phase || "queued"] || "正在处理头像")
    : avatarTask?.state === "cancelled" ? (avatarTask.phase === "cancel_unsent"
      ? "已在派发前取消" : "已停止应用头像；已派发的请求可能计费")
    : avatarTask?.state === "failed" ? avatarTaskErrorMessage(avatarTask)
    : avatarTask?.application_status === "applied" ? "头像已自动应用" : "头像设置";

  useEffect(() => {
    setReferenceBusy(false); setCancellingAvatar(false); setAvatarError(""); setUploadingAvatar(false); setCropState(null);
    setLoadingAvatarSource(false); sourceRequest.current = null;
    refreshedTasks.current = new Set();
  }, [captureReferenceOwner]);
  useEffect(() => {
    if (avatarTask?.application_status !== "applied" || refreshedTasks.current.has(avatarTask.task_id)) return;
    const isCurrent = captureReferenceOwner();
    refreshedTasks.current.add(avatarTask.task_id);
    void refreshRoleMedia(routeRoleId).catch(error => {
      refreshedTasks.current.delete(avatarTask.task_id);
      if (isCurrent()) setAvatarError(errorUserMessage(error, "头像已应用，资料刷新失败，请刷新页面"));
    });
  }, [avatarTask, captureReferenceOwner, refreshRoleMedia, routeRoleId]);
  useEffect(() => {
    const imageSrc = cropState?.imageSrc;
    return () => { if (imageSrc) URL.revokeObjectURL(imageSrc); };
  }, [cropState?.imageSrc]);

  const captureCropContext = () => ({ roleId: currentRole?.role_id ?? routeRoleId,
    mediaRevision: currentRole?.media_revision ?? 0, operationId: crypto.randomUUID(), isCurrent: captureReferenceOwner() });
  const captureAvatarSelectionOwner = () => {
    const context = captureCropContext();
    selectionContext.current = context;
    return context.isCurrent;
  };
  const openImage = async (url: string, originalAssetId?: string | null, sourceIsPortrait = false) => {
    if (!currentRole || avatarBusy || sourceRequest.current?.isCurrent()) return;
    const context = captureCropContext();
    sourceRequest.current = context;
    setAvatarError(""); setLoadingAvatarSource(true);
    try {
      const blob = await fetchAssetBlob(url, runtime.backendPath);
      if (!blob.type) throw new Error("图片缺少文件类型");
      await checkImageUpload(blob);
      if (!context.isCurrent()) return;
      const extension = blob.type === "image/jpeg" ? "jpg" : blob.type === "image/webp" ? "webp" : "png";
      const safeName = (currentRole.role_name || "role").replace(/[\\/:*?"<>|]+/g, "-").trim() || "role";
      const fileName = `${safeName}-${sourceIsPortrait ? "avatar-source" : "original"}.${extension}`;
      setCropState({ ...context, imageSrc: URL.createObjectURL(blob), fileName, originalAssetId,
        phase: sourceIsPortrait ? "avatar" : "portrait", portraitFile: sourceIsPortrait ? new File([blob], `${safeName}-portrait.${extension}`, { type: blob.type }) : null });
    } catch (error) {
      if (context.isCurrent()) setAvatarError(`${errorUserMessage(error, "图片载入失败")}；请重试载入原图`);
    } finally {
      if (sourceRequest.current === context && context.isCurrent()) {
        sourceRequest.current = null; setLoadingAvatarSource(false);
      }
    }
  };
  const handleGenerateAvatar = async () => {
    if (!currentRole || generationBusy || submission.current) return;
    submission.current = true; setSubmittingGeneration(true);
    const isCurrent = captureReferenceOwner(); setAvatarError(""); setUploadingAvatar(true);
    try { await startAvatarGeneration(currentRole.role_id); }
    catch (error) { if (isCurrent()) setAvatarError(errorUserMessage(error, "头像任务创建失败，请重试")); }
    finally { if (isCurrent()) { submission.current = false; setSubmittingGeneration(false); setUploadingAvatar(false); } }
  };
  const handleRecropAvatar = () => {
    const source = currentRole?.original_url || currentRole?.portrait_url || currentRole?.avatar_url;
    if (source) return openImage(source, currentRole?.original_asset_id, !currentRole?.original_url);
  };
  const handleUploadRoleReference = async (file: File): Promise<AppearanceReferenceItem> => {
    if (!currentRole || roleEditingLocked) throw new Error("当前资料只读");
    const isCurrent = captureReferenceOwner();
    const previousUrls = new Set(currentRole.visual_reference_urls || []);
    setAvatarError(""); setReferenceBusy(true);
    try {
      const result = await uploadRoleVisualReference(currentRole.role_id, file);
      const url = result.visual_reference_urls.find(url => !previousUrls.has(url)) || result.visual_reference_urls.at(-1);
      if (!url) throw new Error("uploaded reference url is unavailable");
      return { url, title: `参考图 ${result.visual_reference_urls.length}`, evidenceLabel: "用户确认" };
    } catch (error) {
      if (isCurrent()) setAvatarError(errorUserMessage(error, "参考图上传失败，请稍后重试"));
      throw error;
    } finally { if (isCurrent()) setReferenceBusy(false); }
  };
  const handleDeleteRoleReference = async (url: string) => {
    if (!currentRole || roleEditingLocked) return;
    const isCurrent = captureReferenceOwner(); setAvatarError(""); setReferenceBusy(true);
    try { await deleteRoleVisualReference(currentRole.role_id, url); }
    catch (error) {
      if (isCurrent()) setAvatarError(errorUserMessage(error, "参考图删除失败，请稍后重试"));
      throw error;
    } finally { if (isCurrent()) setReferenceBusy(false); }
  };
  const handleDownloadRoleImage = async () => {
    const source = currentRole?.portrait_url || currentRole?.avatar_url;
    if (!source || loadingAvatarSource || uploadingAvatar) return;
    const isCurrent = captureReferenceOwner();
    setAvatarError("");
    try {
      const blob = await fetchAssetBlob(source, runtime.backendPath);
      if (!isCurrent()) return;
      const extension = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" } as Record<string, string>)[blob.type];
      const name = downloadBasename(currentRole?.role_name ?? "", "角色");
      await downloadBlob(blob, `${name}-portrait${extension ? `.${extension}` : ""}`, isCurrent);
    } catch (error) { if (isCurrent()) setAvatarError(errorUserMessage(error, "图片下载失败，请重试")); }
  };
  const handleAvatarFileSelected = async (file: File) => {
    const context = selectionContext.current;
    if (!context.isCurrent?.() || roleEditingLocked) return;
    const current = () => selectionContext.current === context && context.isCurrent?.();
    try {
      await checkImageUpload(file);
      if (current()) {
        setAvatarError("");
        setCropState({ ...context, imageSrc: URL.createObjectURL(file), fileName: file.name, phase: "portrait", portraitFile: null, originalFile: file });
      }
    } catch (error) {
      if (current()) setAvatarError(errorUserMessage(error, "图片读取失败"));
    }
  };
  const handleCropCancel = () => { if (!savingCrop.current?.isCurrent?.() && !uploadingAvatar) { if (cropState) URL.revokeObjectURL(cropState.imageSrc); setCropState(null); } };
  const handleCropConfirm = async (croppedFile: File) => {
    if (roleEditingLocked || !cropState?.isCurrent?.() || !cropState.roleId || uploadingAvatar || savingCrop.current?.isCurrent?.()) return;
    if (cropState.phase === "portrait") {
      setCropState({ ...cropState, phase: "avatar", portraitFile: croppedFile }); return;
    }
    if (!cropState.portraitFile) return;
    const context = cropState;
    savingCrop.current = context;
    setUploadingAvatar(true); setAvatarError("");
    try {
      const receipt = await uploadRoleImages(context.roleId!, context.portraitFile!, croppedFile, {
        mediaRevision: context.mediaRevision, originalAssetId: context.originalAssetId,
        operationId: context.operationId, originalFile: context.originalFile,
      });
      if (context.isCurrent?.() && receipt) {
        if (context.originalAssetId && (receipt.source_asset_id ?? receipt.original_asset_id) !== context.originalAssetId) {
          setAvatarError("头像已在其他操作中更新，已同步当前图片；请重新打开裁剪确认");
        }
        URL.revokeObjectURL(context.imageSrc); setCropState(null);
      }
    } catch (error) {
      if (context.isCurrent?.()) setAvatarError(errorUserMessage(error, "头像未保存，请重试；若头像已变更，请关闭后重新调整"));
    } finally {
      if (savingCrop.current === context) savingCrop.current = null;
      if (context.isCurrent?.()) setUploadingAvatar(false);
    }
  };
  async function cancelAvatar() {
    if (!avatarTask || !generatingAvatar || cancellingAvatar) return;
    const isCurrent = captureReferenceOwner();
    const expectedSessionId = selectCurrentAuthSessionId(useAuthStore.getState());
    if (!expectedSessionId) return;
    setCancellingAvatar(true);
    setAvatarError("");
    try {
      await taskCenterApi.cancelAvatar(avatarTask.task_id, { expectedSessionId }, runtime.backendPath);
      if (isCurrent()) await refresh();
    } catch (error) {
      if (isCurrent()) setAvatarError(errorUserMessage(error, "暂时无法取消头像生成"));
    } finally {
      if (isCurrent()) setCancellingAvatar(false);
    }
  }
  return { roleEditingLocked, refreshAvatarTask: refresh, submittingGeneration, uploadingAvatar, loadingAvatarSource, avatarError: avatarError || avatarTaskLoadError || "", referenceBusy, cropState,
    avatarTask, avatarStatus, generatingAvatar, cancelAvatar, cancellingAvatar, avatarGenerationPaused, generationBusy, avatarBusy,
    captureReferenceOwner, captureAvatarSelectionOwner, handleGenerateAvatar, handleUploadRoleReference,
    handleDeleteRoleReference, handleDownloadRoleImage, handleAvatarFileSelected, handleRecropAvatar, handleCropCancel, handleCropConfirm };
}
