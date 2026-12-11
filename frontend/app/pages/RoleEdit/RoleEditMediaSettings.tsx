import { useEffect, useRef, useState } from "react";
import { Download, ImagePlus, Loader2, Maximize2, UserRound, Sparkles, X, Check, Clock3 } from "lucide-react";
import AppearanceReferencePack from "~/components/role/AppearanceReferencePack";
import { RoleAvatarMedia } from "~/components/role/RoleAvatarMedia";
import { T2Button } from "~/components/ui/t2-button";
import { T2FileTrigger } from "~/components/ui/t2-file-trigger";
import "./RoleEditMedia.css";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "~/components/ui/dialog";
import type { RoleEditPageViewScope } from "./RoleEdit";

/** 仅组合现有媒体组件；生成参数在设置中，裁剪结果由后台自动应用。 */
export function RoleEditMediaSettings({ scope }: { scope: RoleEditPageViewScope }) {
  const [open, setOpen] = useState(false);
  const generationTrigger = useRef<HTMLButtonElement>(null);
  const { currentRole, roleAvatarUrl, avatarStatus, avatarError, avatarTask,
    avatarBusy, loadingAvatarSource, cropState, generationBusy, generatingAvatar, avatarGenerationPaused, roleReferences, routeRoleId, runtime,
    handleGenerateAvatar, handleUploadRoleReference, handleDeleteRoleReference,
    handleAvatarFileSelected, captureAvatarSelectionOwner, captureReferenceOwner, handleRecropAvatar,
    handleDownloadRoleImage, hasRoleImage } = scope;
  useEffect(() => { setOpen(false); }, [captureReferenceOwner]);
  useEffect(() => { if (cropState) setOpen(false); }, [cropState]);
  if (!currentRole) return null;
  const closeThen = (action: () => void) => { setOpen(false); action(); };
  const placeholder = <div className="role-media-placeholder"><UserRound size={40} strokeWidth={1} aria-hidden="true" /><span>暂无图片</span></div>;
  return <section aria-label="角色图片" aria-busy={loadingAvatarSource || generatingAvatar} className="role-media-studio">
    <div className="role-media-previews">
      <figure className="role-media-portrait">
        <div className="role-media-frame"><RoleAvatarMedia assetReference={currentRole.portrait_url} backendPath={runtime.backendPath} roleId={routeRoleId}
          alt={`${currentRole.role_name}半身像`} className="role-media-image" fallback={placeholder} /></div>
        <figcaption>角色卡片<span>半身像</span></figcaption>
      </figure>
      <figure className="role-media-avatar">
        <div className="role-media-avatar-frame"><RoleAvatarMedia assetReference={roleAvatarUrl} backendPath={runtime.backendPath}
          alt={`${currentRole.role_name}头像`} roleId={routeRoleId} className="role-media-image" fallback={placeholder} /></div>
        <figcaption>聊天头像<span>方形裁剪</span></figcaption>
      </figure>
    </div>
    <div className="role-media-tools">
      {!currentRole.archived_at && <><div className="role-media-description"><h3>{hasRoleImage ? "更新角色形象" : "添加角色形象"}</h3>
        <p>上传一张图片，分别裁剪半身像与头像。</p></div>
        <div className="role-media-actions">
          <T2FileTrigger label="上传图片" accept="image/png,image/jpeg,image/webp" disabled={avatarBusy}
            captureSelectionOwner={captureAvatarSelectionOwner} onFileSelect={file => closeThen(() => handleAvatarFileSelected(file))}
            icon={<><ImagePlus className="mr-2 size-4" />上传图片</>} />
          {hasRoleImage ? <T2Button variant="outline" disabled={avatarBusy} onClick={() => void handleRecropAvatar()}>
            {loadingAvatarSource ? <Loader2 aria-hidden="true" className="mr-2 size-4 animate-spin" /> : <Maximize2 className="mr-2 size-4" />}
            {loadingAvatarSource ? "正在载入原图…" : "调整裁剪"}</T2Button> : null}
          {hasRoleImage ? <T2Button variant="ghost" disabled={avatarBusy} onClick={() => void handleDownloadRoleImage()}>
            <Download className="mr-2 size-4" />下载当前图片</T2Button> : null}
        </div>
      <T2Button ref={generationTrigger} variant="outline" onClick={() => setOpen(true)} className="role-media-generate"><Sparkles size={16} aria-hidden="true" />{generatingAvatar ? "查看生成进度" : "生成图片"}</T2Button>
      {!scope.roleEditingLocked && avatarStatus !== "头像设置" && <p role="status" className="role-media-status">{avatarStatus}</p>}
      </>}
      {currentRole.archived_at && hasRoleImage ? <T2Button variant="ghost" disabled={loadingAvatarSource || scope.uploadingAvatar} onClick={() => void handleDownloadRoleImage()}>
        <Download className="mr-2 size-4" />下载当前图片</T2Button> : null}
      {avatarError && <p role="alert" className="role-media-error">{avatarError}</p>}
    </div>
    <Dialog open={open && !currentRole.archived_at} onOpenChange={setOpen}>
      <DialogContent presentation="themed" showCloseButton={false} className="role-generation-dialog"
        onCloseAutoFocus={event => { event.preventDefault(); generationTrigger.current?.focus(); }}>
        <header className="role-generation-header">
          <span className="role-generation-mark"><Sparkles size={22} aria-hidden="true" /></span>
          <div><DialogTitle>生成角色图片</DialogTitle><DialogDescription>{currentRole.role_name} · 头像与半身像</DialogDescription></div>
          <T2Button variant="ghost" size="icon" aria-label="关闭弹窗" onClick={() => setOpen(false)}><X size={20} aria-hidden="true" /></T2Button>
        </header>
        <div className="role-generation-body">
          <AppearanceReferencePack roleId={routeRoleId} references={roleReferences} busy={generationBusy}
            presentation="gallery" backendPath={runtime.backendPath} maxReferences={3}
            onUploadReference={handleUploadRoleReference} onDeleteReference={handleDeleteRoleReference} />
          <div className="role-generation-status" role="status" data-error={Boolean(avatarError || avatarTask?.state === "failed")}>
            {generatingAvatar ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : avatarTask?.application_status === "applied" ? <Check size={18} aria-hidden="true" /> : <Clock3 size={18} aria-hidden="true" />}
            <div><strong>{avatarGenerationPaused ? "自动生成已暂停" : avatarStatus === "头像设置" ? "生成后自动应用" : avatarStatus}</strong>
              <p>{avatarError || "关闭窗口不影响后台任务，可稍后回来查看。"}</p></div>
          </div>
        </div>
        <footer className="role-generation-footer">
          <T2Button onClick={() => void handleGenerateAvatar()} disabled={generationBusy}>
            {generatingAvatar ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}
            {avatarGenerationPaused ? "生成已暂停" : generatingAvatar ? "后台处理中…" : "开始生成"}
          </T2Button>
        </footer>
      </DialogContent>
    </Dialog>
  </section>;
}
