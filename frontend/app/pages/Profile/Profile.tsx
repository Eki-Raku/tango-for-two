import { useSceneNavigate } from "~/components/transition/SceneCut";
import { T2Label } from "~/components/ui/t2-label";
import {
  Camera,
  LogOut,
  Mail,
  ChevronRight,
  Globe2,
  Monitor,
  ShieldCheck,
  Pencil,
  Phone,
  Trash2,
  UserRound,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";

import { Avatar, AvatarFallback, AvatarImage } from "~/components/ui/avatar";
import { T2Select } from "~/components/ui/t2-select";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import { T2AvatarCropper } from "~/components/ui/t2-avatar-cropper";
import { T2Button } from "~/components/ui/t2-button";
import { T2Input } from "~/components/ui/t2-input";
import { T2Toast } from "~/components/ui/t2-toast";
import { useT2Notice } from "~/hooks/useT2Notice";
import { useAppConfig } from "~/hooks/useAppConfig";
import {
  authApi,
  type AuthChannel,
  type AuthContext,
  type AuthGender,
  type AuthSessionSummary,
  type AuthUserProfile,
} from "~/lib/api";
import { errorUserMessage } from "~/lib/api-error";
import { useAuthenticatedAssetUrl } from "~/lib/private-assets";
import { ProfileTimezoneField } from "~/pages/Profile/ProfileTimezoneField";
import { GENDER_OPTIONS, genderLabel, maskContact, profileDisplayTimezone, validateProfileDraft } from "~/pages/Profile/profileDomain";
import { performProfileLogout } from "~/pages/Profile/profileLogout";
import { ProfileSessionsSection } from "~/pages/Profile/ProfileSessionsSection";
import { ProfileDataSection } from "~/pages/Profile/ProfileDataSection";
import { buildTimezoneOptions } from "./timezoneCatalog";
import { normalizeDisplayDeviceLabel } from "~/lib/device-identity";
import { ProfileContactDialog } from "./ProfileContactDialog";
import { ContactRow } from "~/pages/Profile/ProfileContactRow";
import { useAuthStore } from "~/stores";
import { checkImageUpload } from "~/lib/image-upload";
import { createAccountSessionKey, currentAccountScopeKey, selectCurrentAuthSessionId } from "~/lib/account-scope";
import "./Profile.css";
import { useGuide } from "~/features/onboarding/GuideProvider";
import { useAccess } from "~/features/access/AccessProvider";



export default function ProfilePage() {
  const config = useAppConfig();
  const accountId = useAuthStore(state => state.user?.user_id);
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const ownerKey = createAccountSessionKey({ backendPath: config.backendPath, accountId, sessionId });
  return ownerKey ? <ScopedProfilePage key={ownerKey} ownerKey={ownerKey} /> : null;
}

function ScopedProfilePage({ ownerKey }: { ownerKey: string }) {
  const { can } = useAccess();
  const guide = useGuide();
  const navigate = useSceneNavigate();
  const config = useAppConfig();
  const user = useAuthStore((state) => state.user);
  const logout = useAuthStore((state) => state.logout);
  const status = useAuthStore((state) => state.status);
  const updateUser = useAuthStore((state) => state.updateUser);
  const [context, setContext] = useState<AuthContext | null>(null);
  const { notice, showNotice, showError, clearNotice } = useT2Notice();
  const [busy, setBusy] = useState(false);
  const [sessions, setSessions] = useState<AuthSessionSummary[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [revokingSessionId, setRevokingSessionId] = useState("");
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [timezoneOpen, setTimezoneOpen] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [sessionsError, setSessionsError] = useState("");
  const [allLogoutOpen, setAllLogoutOpen] = useState(false);
  const [cropState, setCropState] = useState<{ imageSrc: string; fileName: string } | null>(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [avatarDeleteOpen, setAvatarDeleteOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileName, setProfileName] = useState("");
  const [profileGender, setProfileGender] = useState<AuthGender>(null);
  const [profileErrors, setProfileErrors] = useState<Record<string, string>>({});
  const [profileSubmitError, setProfileSubmitError] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [timezone, setTimezone] = useState("");
  const [savingTimezone, setSavingTimezone] = useState(false);
  const [timezoneError, setTimezoneError] = useState("");
  const [contactChannel, setContactChannel] = useState<AuthChannel | null>(null);
  const [contactTarget, setContactTarget] = useState("");
  const [contactCode, setContactCode] = useState("");
  const [contactCodeSent, setContactCodeSent] = useState(false);
  const [contactRequests, setContactRequests] = useState<Partial<Record<AuthChannel, {
    target: string; cooldownUntil: number; expiresAt: number;
  }>>>({});
  const [contactClock, setContactClock] = useState(Date.now);
  const contactRequest = contactChannel ? contactRequests[contactChannel] : undefined;
  const contactCooldown = Math.max(0, Math.ceil(((contactRequest?.cooldownUntil ?? 0) - contactClock) / 1000));
  const [contactError, setContactError] = useState("");
  const [contactBusy, setContactBusy] = useState(false);
  const [deleteContactChannel, setDeleteContactChannel] = useState<AuthChannel | null>(null);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const avatarSelection = useRef(0);
  useEffect(() => () => { avatarSelection.current++; }, []);

  useEffect(() => () => {
    if (cropState) URL.revokeObjectURL(cropState.imageSrc);
  }, [cropState]);

  useEffect(() => {
    if (!contactCooldown) return;
    const timer = window.setTimeout(() => setContactClock(Date.now()), 1000);
    return () => window.clearTimeout(timer);
  }, [contactClock, contactCooldown]);

  useEffect(() => {
    let cancelled = false;
    void Promise.allSettled([authApi.context(), authApi.sessions()])
      .then(([contextResult, sessionsResult]) => {
        if (cancelled) return;
        if (contextResult.status === "fulfilled") {
          setContext(contextResult.value);
        } else {
          showError(errorUserMessage(contextResult.reason, "账号状态读取失败"));
        }
        if (sessionsResult.status === "fulfilled") {
          setSessions(sessionsResult.value);
        } else {
          setSessionsError(errorUserMessage(sessionsResult.reason, "登录设备读取失败"));
        }
        setSessionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [showError]);

  const currentUser = context?.user || user;
  const displayTimezone = profileDisplayTimezone(currentUser);
  const timezoneLabel = buildTimezoneOptions([displayTimezone])[0]?.label || displayTimezone;
  const currentSession = sessions.find((item) => item.current);
  const joinedAt = currentUser?.created_at ? new Date(currentUser.created_at) : null;
  const joinedLabel = joinedAt && Number.isFinite(joinedAt.getTime())
    ? `${joinedAt.toLocaleDateString("zh-CN", { year: "numeric", month: "long", timeZone: displayTimezone })}加入` : "";

  async function revokeOtherSessions() {
    setBusy(true);
    try {
      const result = await authApi.revokeOtherSessions();
      setSessions((items) => items.filter(item => item.current));
      showNotice(result.revoked_count ? `已退出 ${result.revoked_count} 个其他会话` : "没有其他登录会话");
      return true;
    } catch (error) {
      showError(errorUserMessage(error, "退出其他设备失败"));
      return false;
    } finally { setBusy(false); }
  }

  async function refreshSessions() {
    setSessionsLoading(true);
    setSessionsError("");
    try { setSessions(await authApi.sessions()); }
    catch (error) { setSessionsError(errorUserMessage(error, "登录设备读取失败")); }
    finally { setSessionsLoading(false); }
  }

  const avatarUrl = useAuthenticatedAssetUrl(
    currentUser?.avatar_url,
    config.backendPath,
    currentUser?.user_id || "",
  );

  useEffect(() => {
    setTimezone(displayTimezone);
  }, [currentUser?.user_id, displayTimezone]);

  function applyProfile(updated: AuthUserProfile) {
    if (currentAccountScopeKey(config.backendPath, useAuthStore.getState().user?.user_id) !== ownerKey) return;
    updateUser(updated);
    setContext((previous) => previous
      ? { ...previous, user: updated }
      : { authenticated: true, anonymous: false, mode: config.mode, user: updated });
  }

  function openProfileEditor() {
    setProfileName(currentUser?.user_name || "");
    setProfileGender(currentUser?.gender || null);
    setProfileErrors({});
    setProfileSubmitError("");
    setTimezoneError("");
    setProfileOpen(true);
  }

  async function saveProfile() {
    const errors = validateProfileDraft({
      user_name: profileName,
      gender: profileGender,
      timezone,
    });
    if (Object.keys(errors).length) {
      setProfileErrors(errors);
      return;
    }
    setSavingProfile(true);
    setProfileSubmitError("");
    try {
      applyProfile(await authApi.updateProfile({
        user_name: profileName.trim(),
        gender: profileGender,
      }));
      setProfileOpen(false);
      guide?.saved("name");
      showNotice("个人资料已更新");
    } catch (error) {
      setProfileSubmitError(errorUserMessage(error, "个人资料更新失败"));
    } finally {
      setSavingProfile(false);
    }
  }

  async function saveTimezone() {
    const selectedTimezone = timezone.trim();
    if (!selectedTimezone) {
      setTimezoneError("请选择时区");
      return;
    }
    if (Intl.DateTimeFormat && selectedTimezone) {
      try {
        Intl.DateTimeFormat("zh-CN", { timeZone: selectedTimezone }).format(new Date());
      } catch {
        setTimezoneError("时区格式不正确");
        return;
      }
    }

    setTimezoneError("");
    setSavingTimezone(true);
    try {
      applyProfile(await authApi.updateTimezones({
        user_timezone: selectedTimezone,
        display_timezone: selectedTimezone,
      }));
      setTimezoneOpen(false);
      guide?.saved("timezone");
      showNotice("时区已更新");
    } catch (error) {
      showError(errorUserMessage(error, "时区更新失败"));
    } finally {
      setSavingTimezone(false);
    }
  }

  function openContactEditor(channel: AuthChannel) {
    setContactChannel(channel);
    const now = Date.now();
    const issued = contactRequests[channel];
    const resumable = issued && issued.expiresAt > now;
    setContactClock(now);
    setContactTarget(resumable ? issued.target : (channel === "email" ? currentUser?.email : currentUser?.phone) || "");
    setContactCode("");
    setContactCodeSent(Boolean(resumable));
    setContactError("");
  }

  async function sendContactCode() {
    if (contactBusy || contactCooldown > 0) return;
    if (!contactChannel || !contactTarget.trim()) {
      setContactError(contactChannel === "email" ? "请输入邮箱" : "请输入手机号");
      return;
    }
    const target = contactTarget.trim();
    const savedTarget = contactChannel === "email" ? currentUser?.email : currentUser?.phone;
    if (target === savedTarget) {
      setContactError("请输入新的联系方式");
      return;
    }
    setContactBusy(true);
    try {
      const result = await authApi.sendContactCode(target, contactChannel);
      const now = Date.now();
      setContactClock(now);
      setContactRequests(previous => ({
        ...previous,
        [contactChannel]: { target, cooldownUntil: now + result.cooldown_seconds * 1000, expiresAt: now + result.expires_in * 1000 },
      }));
      setContactCodeSent(true);
      setContactCode("");
      setContactError("");
    } catch (error) {
      setContactError(errorUserMessage(error, "验证码发送失败"));
    } finally {
      setContactBusy(false);
    }
  }

  async function verifyContact() {
    if (!contactChannel || contactBusy) return;
    if (!/^\d{6}$/.test(contactCode)) {
      setContactError("请输入 6 位验证码");
      return;
    }
    setContactBusy(true);
    try {
      applyProfile(await authApi.verifyContact({
        target: contactTarget.trim(),
        channel: contactChannel,
        code: contactCode,
      }));
      setContactRequests(previous => ({ ...previous, [contactChannel]: undefined }));
      setContactChannel(null);
      showNotice(contactChannel === "email" ? "邮箱已更新" : "手机号已更新");
    } catch (error) {
      setContactError(errorUserMessage(error, "联系方式更新失败"));
    } finally {
      setContactBusy(false);
    }
  }

  async function deleteContact() {
    if (!deleteContactChannel) return;
    setContactBusy(true);
    try {
      applyProfile(await authApi.deleteContact(deleteContactChannel));
      setDeleteContactChannel(null);
      setContactChannel(null);
      showNotice("联系方式已解绑");
    } catch (error) {
      showError(errorUserMessage(error, "解绑失败"));
    } finally {
      setContactBusy(false);
    }
  }

  async function handleLogout(scope: "current" | "all" = "current") {
    setBusy(true);
    try {
      await performProfileLogout({ scope, logout, navigate, setNotice: showError });
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeSession(sessionId: string) {
    setRevokingSessionId(sessionId);
    try {
      await authApi.revokeSession(sessionId);
      setSessions((current) => current.filter((item) => item.session_id !== sessionId));
      showNotice("该会话已退出");
      return true;
    } catch (error) {
      showError(errorUserMessage(error, "会话退出失败"));
      return false;
    } finally {
      setRevokingSessionId("");
    }
  }

  async function handleAvatarFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const session = selectCurrentAuthSessionId(useAuthStore.getState());
    const ticket = ++avatarSelection.current;
    const current = () => ticket === avatarSelection.current && selectCurrentAuthSessionId(useAuthStore.getState()) === session;
    try {
      await checkImageUpload(file);
      if (current()) setCropState({ imageSrc: URL.createObjectURL(file), fileName: file.name });
    } catch (error) {
      if (current()) showError(errorUserMessage(error, "图片读取失败"));
    }
  }

  function handleCropCancel() {
    if (cropState) URL.revokeObjectURL(cropState.imageSrc);
    setCropState(null);
  }

  async function handleCropConfirm(croppedFile: File) {
    if (!cropState || !currentUser) return;
    setUploadingAvatar(true);
    try {
      const result = await authApi.uploadAvatar(croppedFile);
      applyProfile({ ...currentUser, avatar_url: result.avatar_url });
      URL.revokeObjectURL(cropState.imageSrc);
      setCropState(null);
      showNotice("头像已更新");
      guide?.saved("avatar");
    } catch (error) {
      showError(errorUserMessage(error, "头像更新失败"));
    } finally {
      setUploadingAvatar(false);
    }
  }

  async function handleAvatarDelete() {
    setUploadingAvatar(true);
    try {
      await authApi.deleteAvatar();
      if (currentUser) applyProfile({ ...currentUser, avatar_url: null });
      setAvatarDeleteOpen(false);
      showNotice("头像已删除");
    } catch (error) {
      showError(errorUserMessage(error, "头像删除失败"));
    } finally {
      setUploadingAvatar(false);
    }
  }

  return (
    <section className="profile-scene soft-scrollbar" aria-label="个人主页">
      <T2Toast message={notice.message} tone={notice.tone} onDismiss={clearNotice} />
      <div className="profile-layout">
        <header className="profile-identity">
          <div className="profile-avatar-wrap">
            <T2Button type="button" variant="ghost" onClick={() => avatarInputRef.current?.click()}
              data-guide="profile-avatar" disabled={!can("profile.manage") || uploadingAvatar} aria-label="更换头像" className="profile-avatar-button">
              <Avatar className="profile-avatar">
                {avatarUrl ? <AvatarImage src={avatarUrl} alt="账号头像" /> : null}
                <AvatarFallback>{currentUser?.user_name?.trim().slice(0, 1) || <UserRound />}</AvatarFallback>
              </Avatar>
              <span className="profile-avatar-camera"><Camera className="size-4" aria-hidden="true" /></span>
            </T2Button>
          </div>
          <div className="profile-identity-copy">
            <h1>{currentUser?.user_name || "我的账号"}</h1>
            {currentUser?.gender ? <span className="profile-gender">{genderLabel(currentUser.gender)}</span> : null}
            {joinedLabel ? <p className="profile-joined">{joinedLabel}</p> : null}
          </div>
          <T2Button data-guide="profile-edit" variant="outline" disabled={!can("profile.manage")} onClick={openProfileEditor} className="profile-edit"><Pencil className="size-4" />编辑资料</T2Button>
        </header>

        <div className="profile-management">
          <section className="profile-group" aria-labelledby="contact-title">
            <header className="profile-group-heading"><ShieldCheck className="size-5" aria-hidden="true" /><h2 id="contact-title">账号与安全</h2></header>
            <div className="profile-row-surface">
              <ContactRow disabled={!can("profile.manage")} icon={<Mail />} label="邮箱" value={maskContact(currentUser?.email, "email")}
                onEdit={() => openContactEditor("email")} />
              <ContactRow disabled={!can("profile.manage")} icon={<Phone />} label="手机号" value={maskContact(currentUser?.phone, "sms")}
                onEdit={() => openContactEditor("sms")} />
              <T2Button variant="ghost" className="profile-account-row" aria-haspopup="dialog" onClick={() => { setDevicesOpen(true); void refreshSessions(); }}>
                <span className="profile-row-icon"><Monitor /></span>
                <span className="profile-row-copy"><span>登录设备</span><small>{sessionsLoading ? "正在读取登录会话" : sessionsError ? "读取失败，点击重试" : currentSession ? normalizeDisplayDeviceLabel(currentSession.device_label, currentSession.user_agent) : "查看登录会话"}</small></span>
                <span className="profile-row-action">{!sessionsLoading && !sessionsError ? `${sessions.length} 个会话` : "管理"}<ChevronRight /></span>
              </T2Button>
            </div>
          </section>

          <section className="profile-group" aria-labelledby="timezone-title">
            <header className="profile-group-heading"><Globe2 className="size-5" aria-hidden="true" /><h2 id="timezone-title">地区与时间</h2></header>
            <div className="profile-row-surface">
              <T2Button data-guide="profile-timezone" variant="ghost" disabled={!can("profile.manage")} className="profile-account-row" aria-haspopup="dialog" onClick={() => { setTimezone(displayTimezone); setTimezoneError(""); setTimezoneOpen(true); }}>
                <span className="profile-row-icon"><Globe2 /></span>
                <span className="profile-row-copy"><span>显示时区</span><small>{timezoneLabel}</small></span>
                <span className="profile-row-action">更改<ChevronRight /></span>
              </T2Button>
            </div>
          </section>
          <ProfileDataSection backendPath={config.backendPath} displayTimezone={displayTimezone} disabled={busy || status === "loading"} />
          <footer className="profile-footer">
            <T2Button variant="ghost" onClick={() => setLogoutOpen(true)} disabled={busy || status === "loading"}><LogOut className="size-4" />退出登录</T2Button>
          </footer>
        </div>
      </div>

      <ProfileSessionsSection open={devicesOpen} onClose={() => setDevicesOpen(false)}
        sessions={sessions} sessionsLoading={sessionsLoading} error={sessionsError} onRefresh={refreshSessions}
        busy={busy} displayTimezone={displayTimezone} revokingSessionId={revokingSessionId}
        setAllLogoutOpen={setAllLogoutOpen} handleRevokeSession={handleRevokeSession} onRevokeOthers={revokeOtherSessions} />

      <ThemedDialog open={timezoneOpen && can("profile.manage")} dirty={timezone !== displayTimezone} title="地区与时间" confirmLabel={savingTimezone ? "保存中" : "保存"} busy={savingTimezone}
        onConfirm={() => void saveTimezone()} onDiscard={() => { setTimezone(displayTimezone); setTimezoneError(""); }} onClose={() => setTimezoneOpen(false)}>
        <div data-guide="profile-timezone-field"><ProfileTimezoneField value={timezone} onChange={(value) => { setTimezone(value); setTimezoneError(""); }} error={timezoneError} /></div>
        <p className="mt-4 text-sm text-muted-foreground">对话、日程与任务时间会按所选时区显示。</p>
      </ThemedDialog>
      <ThemedDialog open={logoutOpen} title="退出当前账号？" confirmLabel="退出登录" busy={busy}
        onConfirm={() => void handleLogout("current")} onClose={() => setLogoutOpen(false)} />

      <T2Input ref={avatarInputRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={handleAvatarFileSelected} />
      <T2AvatarCropper
        open={Boolean(cropState) && can("profile.manage")}
        imageSrc={cropState?.imageSrc ?? null}
        fileName={cropState?.fileName}
        exporting={uploadingAvatar}
        aspect={1}
        exportWidth={480}
        exportHeight={480}
        title="裁剪头像"
        onCancel={handleCropCancel}
        onConfirm={handleCropConfirm}
      />

      <ThemedDialog open={profileOpen && can("profile.manage")} dirty={profileName !== (currentUser?.user_name || "") || (profileGender || null) !== (currentUser?.gender || null)} title="编辑个人资料" confirmLabel="保存" busy={savingProfile} onConfirm={() => void saveProfile()} onClose={() => setProfileOpen(false)}>
        <div className="grid gap-4">
          <T2Label data-guide="profile-name" className="grid gap-2 text-sm">
            <span>称呼 <span className="text-destructive">*</span></span>
            <T2Input
              value={profileName}
              onChange={(event) => {
                setProfileName(event.target.value);
                setProfileErrors((current) => ({ ...current, user_name: "" }));
              }}
              aria-invalid={Boolean(profileErrors.user_name)}
              className={profileErrors.user_name ? "border-destructive ring-2 ring-destructive/20" : ""}
            />
            {profileErrors.user_name ? <span className="text-xs text-destructive">{profileErrors.user_name}</span> : null}
          </T2Label>
          <div className="grid gap-2 text-sm">
            <span>性别</span>
            <T2Select aria-label="性别" value={profileGender || ""} options={GENDER_OPTIONS} onValueChange={(next) => setProfileGender((next || null) as AuthGender)} />
          </div>
          {currentUser?.avatar_url ? <T2Button variant="ghost" className="justify-start text-destructive" onClick={() => setAvatarDeleteOpen(true)}><Trash2 className="size-4" />移除头像</T2Button> : null}
          {profileSubmitError ? <p className="text-xs text-destructive">{profileSubmitError}</p> : null}
        </div>
      </ThemedDialog>

      <ProfileContactDialog
        canManage={can("profile.manage")}
        currentUser={currentUser}
        contactChannel={contactChannel}
        contactTarget={contactTarget}
        contactCode={contactCode}
        contactCodeSent={contactCodeSent}
        contactCooldown={contactCooldown}
        contactError={contactError}
        contactBusy={contactBusy}
        setContactChannel={setContactChannel}
        setContactTarget={setContactTarget}
        setContactCode={setContactCode}
        setContactCodeSent={setContactCodeSent}
        setContactError={setContactError}
        setDeleteContactChannel={setDeleteContactChannel}
        verifyContact={verifyContact}
        sendContactCode={sendContactCode}
      />

      <ThemedDialog open={avatarDeleteOpen && can("profile.manage")} title="删除头像？" destructiveConfirm confirmLabel="删除" busy={uploadingAvatar} onConfirm={() => void handleAvatarDelete()} onClose={() => setAvatarDeleteOpen(false)} />
      <ThemedDialog open={Boolean(deleteContactChannel) && can("profile.manage")} title="解绑联系方式？" destructiveConfirm confirmLabel="解绑" busy={contactBusy} onConfirm={() => void deleteContact()} onClose={() => setDeleteContactChannel(null)} />
      <ThemedDialog
        open={allLogoutOpen}
        title="退出全部会话？"
        destructiveConfirm
        confirmLabel="退出全部"
        busy={busy}
        onConfirm={() => {
          setAllLogoutOpen(false);
          void handleLogout("all");
        }}
        onClose={() => setAllLogoutOpen(false)}
      />
    </section>
  );
}
