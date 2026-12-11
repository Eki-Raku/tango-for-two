import { ROLE_TEXT_LIMITS } from "./roleEditDomain";
import { RoleProfileTags } from "./RoleProfileTags";
import { isRoleNameTooLong, ROLE_NAME_TOO_LONG } from "~/lib/role-name";
import { usePanelFade } from "~/components/transition/usePanelFade";
import { SceneReady } from "~/components/transition/SceneCut";
import { T2Label } from "~/components/ui/t2-label";
import { useAccess } from "~/features/access/AccessProvider";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { ArrowLeft, ArrowUpRight, BookOpen, Globe, Image, Loader2, LockKeyhole, MessageSquareQuote, Pencil, Save, ScrollText, Settings2, type LucideIcon } from "lucide-react";
import { RoleEditSkeleton } from "~/components/loading/T2PageSkeletons";
import { RoleEditMediaSettings } from "./RoleEditMediaSettings";
import { RoleStickerManager } from "~/components/role/RoleStickerManager";
import { RoleCardExport } from "~/components/role/RoleCardExport";
import { buildRoleSavePayload, useRoleStore } from "~/stores/roleStore";
import { NoCompanionGuide } from "~/components/role/NoCompanionGuide";
import { T2AvatarCropper } from "~/components/ui/t2-avatar-cropper";
import { T2Button } from "~/components/ui/t2-button";
import { T2Tabs } from "~/components/ui/t2-tabs";
import { T2Checkbox } from "~/components/ui/t2-checkbox";
import { T2Input } from "~/components/ui/t2-input";
import { T2Toast } from "~/components/ui/t2-toast";
import { T2Combobox } from "~/components/ui/t2-combobox";
import { Textarea } from "~/components/ui/textarea";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import "./RoleEdit.css";
import { normalizeRoleTimezone, toggleRoleTimezone } from "./roleTimezone";
import type { RoleEditPageViewScope } from "./RoleEdit";
import { RoleEditDeveloperPanel } from "./RoleEditDeveloperPanel";
import { searchTimezoneOptions } from "../Profile/timezoneCatalog";
export function RoleEditPageView({ scope }: { scope: RoleEditPageViewScope }) {
  const access = useAccess();
  const loadedSnapshot = useRoleStore(state => state.loadedSnapshot);
  const role = scope.currentRole;
  const hasUnsavedRole = Boolean(role && (loadedSnapshot?.role_id !== role.role_id
    || JSON.stringify(buildRoleSavePayload(role, true, false)) !== JSON.stringify(buildRoleSavePayload(loadedSnapshot, true, false))));
  const developerEditingLocked = scope.roleEditingLocked;
  const stickerEditingLocked = scope.roleEditingLocked || !access.can("roles.stickers.manage");
  scope = { ...scope, roleEditingLocked: scope.roleEditingLocked || !access.can("roles.manage"), avatarBusy: scope.avatarBusy || !access.can("roles.manage"), generationBusy: scope.generationBusy || !access.can("roles.manage") };
  const { roleEditingLocked, avatarStatus, generatingAvatar, refreshAvatarTask, TEXT_FIELDS, avatarError, closeDetail, closeDeveloperPanel, cropState, currentRole, defaultRoleTimezone, detailDraft, detailField, detailMeta, devPanelOpen, developerReady, developerError, canManageDeveloper, dismissOperationToast, handleCropCancel, handleCropConfirm, isFollowingUserTimezone, navigate, openDetail, openDeveloperPanel, operationToast, operationTone, roleTimezoneDraft, roleTimezoneOptions, routeRoleId, runtime, saveDetail, saveRoleWithNormalizedTimezone, saving, setDetailDraft, setRoleTimezoneDraft, setToastMsg, updateCurrentRole, uploadingAvatar } = scope;
  const location = useLocation();
  const [activeSection, setActiveSection] = useState("role-basics");
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches);
  const readingRef = useRef<HTMLDivElement>(null);
  usePanelFade(readingRef, activeSection);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 767px)");
    const update = () => setNarrow(media.matches);
    media.addEventListener("change", update);
    update();
    return () => media.removeEventListener("change", update);
  }, []);
  const fieldIcons: Record<string, LucideIcon> = {
    role_background: BookOpen,
    speech_pattern: MessageSquareQuote,
    world_setting: Globe,
    extra_rules: ScrollText,
  };
  const sections = [
    { id: "role-basics", label: "基本信息", icon: Settings2 },
    ...TEXT_FIELDS.map(field => ({ id: `profile-${field.key}`, label: field.label, icon: fieldIcons[field.key] ?? BookOpen })),
    { id: "role-media", label: "图片与表情", icon: Image },
  ];
  useEffect(() => {
    const hash = location.hash.slice(1);
    setActiveSection(hash === "role-stickers" ? "role-media" :
      hash === "role-media" || hash.startsWith("profile-") && TEXT_FIELDS.some(field => hash === `profile-${field.key}`)
        ? hash : "role-basics");
  }, [location.hash, routeRoleId, TEXT_FIELDS]);
  useEffect(() => { readingRef.current?.scrollTo({ top: 0 }); }, [activeSection]);
  const currentRoleId = currentRole?.role_id;
  useEffect(() => {
    if (location.hash !== "#role-stickers" || activeSection !== "role-media" || currentRoleId == null || !runtime.remoteReady) return;
    const manager = document.getElementById("role-stickers");
    if (!manager) return;
    manager.scrollIntoView({ block: "nearest" });
    manager.focus({ preventScroll: true });
  }, [location.hash, activeSection, currentRoleId, runtime.remoteReady]);
  const textEditingLocked = Boolean(currentRole?.archived_at) || !access.can("roles.manage");
  const detailLimit = detailField ? ROLE_TEXT_LIMITS[detailField] : 0;
  const detailTooLong = Array.from(detailDraft).length > detailLimit;
  const nameTooLong = isRoleNameTooLong(currentRole?.role_name ?? "");
  const nameError = nameTooLong ? ROLE_NAME_TOO_LONG : !currentRole?.role_name.trim() ? "请填写角色名称" : "";
  if (!runtime.remoteReady) {
    return (
      <div className="role-profile">
        <RoleEditSkeleton /><SceneReady state="pending" />
      </div>
    );
  }
  if (!routeRoleId) {
    return <div className="role-profile">
      <SceneReady state="empty" />
      <NoCompanionGuide title="没有可用的角色资料" description="从角色列表选择一位角色，或创建新角色。" returnTo="/roles" />
    </div>;
  }
  return (
    <div className="role-profile">
      <SceneReady state={currentRole ? "ready" : scope.roleReadStatus === "failed" ? "error" : "pending"} />
      <T2Toast message={operationToast} tone={operationTone} onDismiss={dismissOperationToast} />
      {!currentRole ? (
        scope.roleReadStatus === "failed" ? <div className="role-profile-task">
          <p role="alert">{scope.roleReadError || "角色资料读取失败"}</p>
          <T2Button variant="outline" onClick={() => void scope.reloadRole()}>重新读取</T2Button>
        </div> : <RoleEditSkeleton />
      ) : (
        <div className="role-profile-content">
          <div className="role-profile-layout">
            <aside className="role-profile-index">
              <div className="role-profile-header">
                <div className="role-profile-header-left">
                  {access.canVisit("/roles") && <T2Button variant="ghost" onClick={() => navigate("/roles", { replace: true })} className="role-profile-back"><ArrowLeft size={16} />角色卡片</T2Button>}
                  <div className="role-profile-identity"><h1>{currentRole.role_name}</h1><p>{currentRole.source_work || "未填写作品来源"}{currentRole.archived_at ? " · 已暂停" : ""}</p></div>
                </div>
                <div className="role-profile-extra">
                  {access.canVisit("/capabilities") && <T2Button variant="ghost" size="sm" onClick={() => navigate(`/capabilities/${routeRoleId}`)} className="role-profile-capabilities">能力与相处<ArrowUpRight size={15} /></T2Button>}
                  {access.can("roles.edit.view") && <RoleCardExport roleId={routeRoleId} roleName={currentRole.role_name} backendPath={runtime.backendPath}
                    enabled={runtime.remoteReady && !saving} unsaved={hasUnsavedRole} />}
                  {canManageDeveloper && <T2Button variant="ghost" size="sm" disabled={developerEditingLocked} onClick={openDeveloperPanel} className="role-profile-developer"><Settings2 size={15} />开发者面板</T2Button>}
                </div>
              </div>
              <T2Tabs id="role-profile-tabs" className="role-profile-tabs" aria-label="角色资料分区"
                orientation={narrow ? "horizontal" : "vertical"} value={activeSection} onValueChange={setActiveSection}
                options={sections.map(section => ({ value: section.id, panelId: section.id,
                  label: <><section.icon size={16} aria-hidden="true" /><span>{section.label}</span></> }))} />
            </aside>
            <div className="role-profile-workspace">
            {scope.profileChanged && <div className="role-profile-task">
              <p role="alert">角色资料已有更新。重新读取会放弃此页未保存的修改。</p>
              <T2Button variant="outline" onClick={() => void scope.reloadRole()}>重新读取角色资料</T2Button>
            </div>}
            <div ref={readingRef} className="role-profile-reading soft-scrollbar">
              <section id="role-basics" role="tabpanel" aria-labelledby="role-profile-tabs-role-basics" tabIndex={0}
                hidden={activeSection !== "role-basics"} className="role-profile-section">
                <h2 className="sr-only">基本信息</h2>
                  <div className="role-profile-basic-fields">
                <div>
                  <T2Label htmlFor="role-edit-name" className="mb-2 block text-sm font-medium">角色名称</T2Label>
                  <T2Input disabled={textEditingLocked}
                    id="role-edit-name"
                    value={currentRole.role_name}
                    required
                    aria-invalid={Boolean(nameError) || undefined}
                    aria-describedby={nameError ? "role-edit-name-error" : undefined}
                    onChange={(event) => updateCurrentRole({ role_name: event.target.value })}
                    placeholder="填入 TA 的名字"
                  />
                  {nameError ? <p id="role-edit-name-error" role="alert" className="mt-1 text-xs text-destructive">{nameError}</p> : null}
                </div>

                <div className="mt-4">
                  <T2Label htmlFor="role-edit-companion-name" className="mb-2 block text-sm font-medium">角色对你的称呼</T2Label>
                  <T2Input disabled={textEditingLocked}
                    id="role-edit-companion-name"
                    value={currentRole.companion_name}
                    onChange={(event) => updateCurrentRole({ companion_name: event.target.value })}
                    placeholder="希望 TA 如何称呼你"
                  />
                </div>

                <RoleProfileTags tags={currentRole.tags ?? []} disabled={textEditingLocked || saving}
                  onChange={tags => updateCurrentRole({ tags })} />
                <dl className="mt-4 grid gap-2">
                  <dt className="text-sm font-medium">交流方式</dt>
                  <dd className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>{currentRole.interaction_mode === "scene" ? "场景互动" : currentRole.interaction_mode === "remote" ? "远程聊天" : "暂未读取"}</span>
                    <span className="text-xs text-muted-foreground">创建后不可更改</span>
                  </dd>
                </dl>
                <div className="mt-4">
                  <p className="mb-2 block text-sm font-medium">角色时区</p>
                  <T2Label className="flex items-center gap-3 rounded-[var(--surface-radius-field)] border border-border/70 bg-background/25 px-3 py-2.5 text-sm">
                    <T2Checkbox
                      checked={isFollowingUserTimezone}
                      disabled={saving || textEditingLocked}
                      onCheckedChange={(followingUserTimezone) => {
                        const nextTimezone = toggleRoleTimezone(
                          currentRole.role_timezone,
                          roleTimezoneDraft,
                          followingUserTimezone,
                          defaultRoleTimezone,
                        );
                        setRoleTimezoneDraft(nextTimezone.draft);
                        updateCurrentRole({ role_timezone: nextTimezone.roleTimezone });
                      }}
                      aria-label="跟随用户时区"
                    />
                    <span>跟随用户时区</span>
                  </T2Label>
                  {!isFollowingUserTimezone ? (
                    <div className="mt-2">
                      <T2Combobox
                        label="角色时区覆盖"
                        placeholder="搜索国家、地区、城市或时区"
                        emptyLabel="没有匹配的时区"
                        filterOptions={(_, query) => searchTimezoneOptions(roleTimezoneOptions, query).slice(0, 80)}
                        value={normalizeRoleTimezone(currentRole.role_timezone) ?? defaultRoleTimezone}
                        disabled={saving || textEditingLocked}
                        options={roleTimezoneOptions}
                        onValueChange={(nextValue) => {
                          const timezone = normalizeRoleTimezone(nextValue);
                          setRoleTimezoneDraft(timezone);
                          updateCurrentRole({ role_timezone: timezone });
                        }}
                      />
                    </div>
                  ) : null}
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    影响角色日程与当地时间。
                  </p>
                </div>
                  <T2Button onClick={() => void saveRoleWithNormalizedTimezone()} disabled={saving || textEditingLocked || nameTooLong || scope.profileChanged}><Save size={16} />{saving ? "保存中…" : "保存基本信息"}</T2Button>
                  </div>
              </section>
              {TEXT_FIELDS.map(field => <section id={`profile-${field.key}`} key={field.key} role="tabpanel"
                aria-labelledby={`role-profile-tabs-profile-${field.key}`} tabIndex={0}
                hidden={activeSection !== `profile-${field.key}`} className="role-profile-section role-profile-text-section">
                <header><h2>{field.label}</h2><T2Button variant="ghost" disabled={saving || textEditingLocked} aria-label={`编辑${field.label}`} onClick={() => openDetail(field.key)}><Pencil size={15} />编辑</T2Button></header>
                <div className="role-profile-prose" data-empty={!currentRole[field.key]?.trim() || undefined}>{currentRole[field.key]?.trim() ? currentRole[field.key] : "尚未填写"}</div>
              </section>)}
              <section id="role-media" role="tabpanel" aria-labelledby="role-profile-tabs-role-media" tabIndex={0}
                hidden={activeSection !== "role-media"} className="role-profile-section role-profile-media">
                <h2 className="sr-only">图片与表情</h2>
                {roleEditingLocked && !currentRole.archived_at && access.can("roles.manage") && <div className="role-profile-task" role="status">
                  {generatingAvatar ? <Loader2 size={20} className="animate-spin" aria-hidden="true" /> : <LockKeyhole size={20} aria-hidden="true" />}
                  <div><strong>{avatarStatus}</strong><span>图片生成或上传结束后将恢复操作</span></div>
                  {generatingAvatar
                    ? <T2Button variant="outline" disabled={scope.cancellingAvatar} onClick={() => void scope.cancelAvatar()}>{scope.cancellingAvatar ? "正在取消…" : "取消生成"}</T2Button>
                    : <T2Button variant="ghost" onClick={() => void refreshAvatarTask()}>刷新状态</T2Button>}
                </div>}
                <RoleEditMediaSettings scope={scope} />
                {access.can("roles.stickers.view") && <div id="role-stickers" tabIndex={-1} className="role-profile-stickers">
                  <RoleStickerManager roleId={currentRole.role_id} backendPath={runtime.backendPath} enabled={runtime.remoteReady} readOnly={stickerEditingLocked} onToast={setToastMsg} />
                </div>}
              </section>
            </div>
            </div>
          </div>

          <ThemedDialog
            open={devPanelOpen && !developerEditingLocked && canManageDeveloper}
            busy={saving || scope.relationshipDebug.saving}
            size="wide"
            title="开发者面板"
            description="调整基础人格、当前关系与事件增量。"
            confirmLabel="关闭"
            cancelLabel={null}
            onClose={closeDeveloperPanel}
            onConfirm={closeDeveloperPanel}
          >
            {canManageDeveloper && devPanelOpen && !developerEditingLocked && (
              developerReady ? <RoleEditDeveloperPanel scope={scope} />
                : developerError ? <div role="alert" className="space-y-3">
                  <p>{developerError}</p>
                  <T2Button variant="outline" onClick={openDeveloperPanel}>重新读取</T2Button>
                </div> : <p role="status">正在读取角色开发设置…</p>
            )}
          </ThemedDialog>

        </div>
      )}
      <T2AvatarCropper
        key={cropState?.phase ?? "closed"}
        open={Boolean(cropState) && !roleEditingLocked}
        imageSrc={cropState?.imageSrc ?? null}
        fileName={cropState?.fileName}
        initialPlacement="top-left"
        exporting={uploadingAvatar}
        aspect={cropState?.phase === "avatar" ? 1 : 240 / 340}
        exportWidth={480}
        exportHeight={cropState?.phase === "avatar" ? 480 : 680}
        title={cropState?.phase === "avatar" ? "第 2 步：裁剪头像" : "第 1 步：裁剪半身像"}
        description={(cropState?.phase === "avatar"
          ? "选择聊天气泡旁显示的方形头像区域。"
          : "先选择角色卡片使用的半身像区域。") + (avatarError ? ` ${avatarError}` : "")}
        confirmLabel={cropState?.phase === "avatar" ? "保存两张图片" : "下一步：裁剪头像"}
        onCancel={handleCropCancel}
        onConfirm={handleCropConfirm}
      />

      <ThemedDialog
        open={detailField !== null && !textEditingLocked}
        confirmDisabled={detailTooLong}
        busy={saving}
        dirty={Boolean(detailField && detailDraft !== ((currentRole?.[detailField] as string) ?? ""))}
        size="wide"
        title={detailMeta ? `编辑${detailMeta.label}` : "编辑资料"}
        confirmLabel="保存修改"
        cancelLabel="取消"
        onClose={closeDetail}
        onConfirm={saveDetail}
      >
        <Textarea
          aria-label={detailMeta?.label || "完整内容"}
          aria-invalid={detailTooLong || undefined}
          value={detailDraft}
          onChange={(event) => setDetailDraft(event.target.value)}
          placeholder={detailMeta?.placeholder}
          className="role-field-detail-textarea"
        />
        <p className={detailTooLong ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>最多 {detailLimit} 个字符 · 已输入 {Array.from(detailDraft).length}</p>
      </ThemedDialog>
    </div>
  );
}
