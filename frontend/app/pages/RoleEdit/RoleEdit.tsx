import { isRoleNameTooLong, ROLE_NAME_TOO_LONG } from "~/lib/role-name";
import { useSceneNavigate } from "~/components/transition/SceneCut";
import { useUnsavedChangesScope } from "~/components/transition/UnsavedChangesProvider";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useParams } from "react-router";
import type { AppearanceReferenceItem } from "~/components/role/appearanceReferencePackModel";
import { canEndRomanticRelationship } from "~/features/relationship/relationshipLifecycleDomain";
import { useFeatureAvailability } from "~/features/feature-availability/useFeatureAvailability";
import { useT2Notice } from "~/hooks/useT2Notice";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";
import { useRosterRoleId } from "~/hooks/useRosterRoleId";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { useAppConfig } from "~/hooks/useAppConfig";
import { useAccess } from "~/features/access/AccessProvider";
import { useAuthStore, useRoleStore, selectCurrentRole, selectRoleSaving, EVENT_TYPES, DELTA_DIMENSIONS } from "~/stores";
import { buildRoleSavePayload } from "~/stores/roleStore";
import { errorUserMessage, isApiError } from "~/lib/api-error";
import { useRoleEditAvatarController } from "./roleEditAvatarController";
import { relationshipApi, roleApi, type BasePoint } from "~/lib/api";
import { buildRoleTimezoneOptions, buildRuntimeRoleTimezoneCatalog, followsUserTimezone, normalizeRoleTimezone } from "./roleTimezone";
import { RoleEditPageView } from "./RoleEditView";
import { useRelationshipDebug } from "./useRelationshipDebug";
import { buildTimezoneOptions } from "../Profile/timezoneCatalog";

import { FALLBACK_BASE_POINT, TEXT_FIELDS, deriveSummary, diffPoint, formatSigned, getAllowIntimateRelationship, normalizePoint, type RelationshipViewState, type TextFieldKey } from "./roleEditDomain";

export function useRoleEditPageController(routeRoleId: number) {
  const { can } = useAccess();
  const canReadRelationship = can("chat.view") || can("capabilities.view");
  const runtime = useAppConfig();
  const captureOwner = useUiRequestOwner(routeRoleId, runtime.backendPath);
  const features = useFeatureAvailability({
    backendPath: runtime.backendPath,
    enabled: runtime.remoteReady,
  });
  const relationshipRequestKey = `${runtime.backendPath || ""}::${routeRoleId}`;
  const navigate = useSceneNavigate();
  const location = useLocation();
  const justCreatedName = (location.state as { justCreatedName?: string } | null)?.justCreatedName ?? null;
  const { notice: localNotice, pushNotice: setToastMsg, clearNotice: clearLocalNotice } = useT2Notice();
  useEffect(() => { if (justCreatedName) setToastMsg(`${justCreatedName} 已创建`, "info"); }, [justCreatedName, setToastMsg]);
  // Which text field's full-content editor dialog is open (null = closed).
  const [detailField, setDetailField] = useState<TextFieldKey | null>(null);
  const [detailDraft, setDetailDraft] = useState("");
  const [finalAffectState, setFinalAffectState] = useState<{ key: string; point: BasePoint } | null>(null);
  const [finalAffectLoadingKey, setFinalAffectLoadingKey] = useState<string | null>(null);
  const [relationshipView, setRelationshipView] = useState<RelationshipViewState | null>(null);
  const [isIntimacyEnableConfirmOpen, setIsIntimacyEnableConfirmOpen] = useState(false);
  const [relationshipLoading, setRelationshipLoading] = useState(false);
  const [relationshipSaving, setRelationshipSaving] = useState(false);
  const [relationshipReloadGeneration, setRelationshipReloadGeneration] = useState(0);
  const [relationshipError, setRelationshipError] = useState("");
  const [developerPanel, setDeveloperPanel] = useState<{ roleId: number; ready: boolean; error?: string } | null>(null);
  const developerRequest = useRef<symbol | null>(null);


  const [mobileConfigExpanded, setMobileConfigExpanded] = useState(false);
  const [mobileRelationshipExpanded, setMobileRelationshipExpanded] = useState(false);


  const [roleTimezoneDraft, setRoleTimezoneDraft] = useState<string | null>(null);
  const roleTimezoneDraftRoleIdRef = useRef<number | null>(null);


  const relationshipRequestKeyRef = useRef(relationshipRequestKey);
  relationshipRequestKeyRef.current = relationshipRequestKey;

  const activeRelationshipView = canReadRelationship && relationshipView && relationshipView.key === relationshipRequestKey
    ? relationshipView
    : null;
  const relationshipPolicy = activeRelationshipView?.policy ?? null;
  const relationshipSummaryInfo = activeRelationshipView?.summary ?? null;
  const relationshipHealth = activeRelationshipView?.health ?? null;
  const allowIntimateRelationship = activeRelationshipView?.allowIntimateRelationship ?? false;
  const intimacySettingLocked = activeRelationshipView?.intimacySettingLocked ?? true;
  const canEndRomantic = canEndRomanticRelationship(
    relationshipPolicy?.relationship_track?.type,
    allowIntimateRelationship,
  );

  // 从 store 获取状态
  const [roleReadStatus, setRoleReadStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [profileChanged, setProfileChanged] = useState(false);
  const roleReadError = useRoleStore(state => state.error?.message);
  const loadedCurrentRole = useRoleStore(selectCurrentRole);
  const currentRole = roleReadStatus === "ready" && loadedCurrentRole?.role_id === routeRoleId ? loadedCurrentRole : null;
  const canManageDeveloper = can("relationship.debug.manage");
  const captureDeveloperOwner = useUiRequestOwner(routeRoleId, runtime.backendPath, canManageDeveloper);
  const devPanelOpen = developerPanel?.roleId === routeRoleId;
  const developerReady = devPanelOpen && developerPanel.ready;
  const developerError = devPanelOpen ? developerPanel.error : undefined;
  useEffect(() => {
    developerRequest.current = null;
    setDeveloperPanel(null);
  }, [captureDeveloperOwner]);
  const relationshipDebug = useRelationshipDebug(
    routeRoleId, runtime.backendPath,
    Boolean(runtime.remoteReady && currentRole && !currentRole.archived_at
      && canManageDeveloper),
    developerReady,
    (previousRevision, revision) => {
      setRelationshipReloadGeneration(generation => generation + 1);
      if (!currentRole?.shared) return;
      // 仅从本次保存用过的修订推进，保留其他修订上的草稿和冲突检查。
      useRoleStore.setState(state => {
        const { currentRole: role, loadedSnapshot: snapshot } = state;
        if (role?.role_id !== routeRoleId || snapshot?.role_id !== routeRoleId
          || snapshot.debug_revision !== previousRevision) return {};
        return {
          currentRole: { ...role, debug_revision: revision },
          loadedSnapshot: { ...snapshot, debug_revision: revision },
        };
      });
    },
  );
  const saving = useRoleStore(selectRoleSaving);
  const notice = useRoleStore((state) => state.notice);
  const relationshipSummary = useRoleStore((state) => state.relationshipSummary);
  const selectedEventType = useRoleStore((state) => state.selectedEventType);

  const {
    loadRole,
    saveRole,
    updateCurrentRole,
    updateBasePoint,
    updateEventDelta,
    resetEventDelta,
    setSelectedEventType,
    clearNotice,
  } = useRoleStore();

  const accountTimezone = useAuthStore((state) => state.user?.user_timezone);
  const roleTimezoneCatalog = useMemo(() => {
    const browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const enumeratedTimezones = typeof Intl.supportedValuesOf === "function"
      ? Intl.supportedValuesOf("timeZone")
      : undefined;
    return buildRuntimeRoleTimezoneCatalog(enumeratedTimezones, browserTimezone, accountTimezone);
  }, [accountTimezone]);
  const supportedRoleTimezones = roleTimezoneCatalog.timezones;
  const defaultRoleTimezone = roleTimezoneCatalog.defaultTimezone;
  const isFollowingUserTimezone = followsUserTimezone(currentRole?.role_timezone);
  const roleTimezoneOptions = useMemo(() => {
    return buildTimezoneOptions(buildRoleTimezoneOptions(supportedRoleTimezones, currentRole?.role_timezone, roleTimezoneDraft));
  }, [currentRole?.role_timezone, roleTimezoneDraft, supportedRoleTimezones]);

  useEffect(() => {
    if (!currentRole || roleTimezoneDraftRoleIdRef.current === currentRole.role_id) return;
    roleTimezoneDraftRoleIdRef.current = currentRole.role_id;
    setRoleTimezoneDraft(normalizeRoleTimezone(currentRole.role_timezone));
  }, [currentRole]);

  const reloadRole = useCallback(async () => {
    const ownsPage = captureOwner();
    setRoleReadStatus("loading");
    const loaded = await loadRole(routeRoleId, { fresh: true });
    if (!ownsPage()) return;
    if (loaded) {
      roleTimezoneDraftRoleIdRef.current = null;
      setDetailField(null);
      setProfileChanged(false);
    }
    setRoleReadStatus(loaded ? "ready" : "failed");
  }, [captureOwner, loadRole, routeRoleId]);

  useEffect(() => {
    if (runtime.remoteReady && routeRoleId) void reloadRole();
  }, [reloadRole, runtime.remoteReady, routeRoleId]);


  useEffect(() => {
    if (!canReadRelationship || !runtime.remoteReady || !routeRoleId) {
      setFinalAffectState(null);
      setFinalAffectLoadingKey(null);
      return;
    }
    let cancelled = false;
    const requestKey = relationshipRequestKey;
    setFinalAffectLoadingKey(requestKey);
    const fetchFinalAffectState = async () => {
      try {
        const aggregate = await relationshipApi.fetchAggregate(routeRoleId, runtime.backendPath);
        if (cancelled) return;
        setFinalAffectState(aggregate ? {
          key: requestKey,
          point: normalizePoint(aggregate, currentRole?.base_point || FALLBACK_BASE_POINT),
        } : null);
      } catch {
        if (!cancelled) setFinalAffectState(null);
      } finally {
        if (!cancelled) {
          setFinalAffectLoadingKey((current) => current === requestKey ? null : current);
        }
      }
    };
    void fetchFinalAffectState();
    return () => {
      cancelled = true;
    };
  }, [canReadRelationship, currentRole?.base_point, relationshipReloadGeneration, relationshipRequestKey, routeRoleId, runtime.backendPath, runtime.remoteReady]);

  useEffect(() => {
    if (!canReadRelationship || !runtime.remoteReady || !routeRoleId) {
      setRelationshipView(null);
      setRelationshipLoading(false);
      return;
    }
    let cancelled = false;
    const requestKey = relationshipRequestKey;
    const fetchRelationshipPolicy = async () => {
      setRelationshipLoading(true);
      setRelationshipError("");
      setRelationshipView(null);
      setIsIntimacyEnableConfirmOpen(false);
      try {
        const response = await relationshipApi.fetchPolicy(routeRoleId, runtime.backendPath);
        if (cancelled) return;
        const nextAllowIntimateRelationship =
          typeof response.allow_intimate_relationship === "boolean"
            ? response.allow_intimate_relationship
            : getAllowIntimateRelationship(response.relationship_policy);
        setRelationshipView({
          key: requestKey,
          policy: response.relationship_policy,
          summary: response.relationship_summary,
          explanation: response.relationship_stage_explanation ?? null,
          health: response.relationship_health,
          intimacyBoundary: response.lineage_id && typeof response.boundary_version === "number"
            ? { lineageId: response.lineage_id, boundaryVersion: response.boundary_version }
            : undefined,
          allowIntimateRelationship: nextAllowIntimateRelationship,
          intimacySettingLocked: response.intimacy_setting_locked === true || nextAllowIntimateRelationship,
        });
      } catch (error) {
        if (!cancelled) {
          setRelationshipView(null);
          setRelationshipError(errorUserMessage(error, "关系设置加载失败，请稍后重试"));
        }
      } finally {
        if (!cancelled) setRelationshipLoading(false);
      }
    };
    void fetchRelationshipPolicy();
    return () => {
      cancelled = true;
    };
  }, [canReadRelationship, relationshipReloadGeneration, relationshipRequestKey, routeRoleId, runtime.backendPath, runtime.remoteReady]);

  const openDetail = (field: TextFieldKey) => {
    setDetailDraft((currentRole?.[field] as string) ?? "");
    setDetailField(field);
  };
  const closeDetail = () => { if (!saving) setDetailField(null); };
  const saveRoleWithNormalizedTimezone = async () => {
    if (!can("roles.manage") || !currentRole || saving || profileChanged || currentRole.archived_at) return false;
    if (!currentRole.role_name.trim()) {
      setToastMsg("请填写角色名称后再保存", "error");
      return false;
    }
    if (isRoleNameTooLong(currentRole.role_name)) {
      setToastMsg(ROLE_NAME_TOO_LONG, "error");
      return false;
    }
    if (currentRole) {
      const normalizedTimezone = normalizeRoleTimezone(currentRole.role_timezone);
      if (normalizedTimezone !== currentRole.role_timezone) {
        updateCurrentRole({ role_timezone: normalizedTimezone });
      }
    }
    const isCurrent = captureOwner();
    try {
      const saved = await saveRole();
      if (!isCurrent() || !saved) return false;
      setToastMsg("角色已保存", "info");
      return true;
    } catch (error) {
      if (isCurrent()) {
        if (isApiError(error) && error.errorCode === "ROLE_PROFILE_CHANGED") setProfileChanged(true);
        setToastMsg(errorUserMessage(error, "角色保存失败"), "error");
      }
      return false;
    }
  };
  const saveDetail = async () => {
    if (!can("roles.manage") || !detailField || saving || !currentRole || currentRole.archived_at) return;
    const isCurrent = captureOwner();
    const field = TEXT_FIELDS.find((f) => f.key === detailField);
    updateCurrentRole({
      [detailField]: detailDraft,
      ...(field
        ? {
            summaries: {
              ...(currentRole?.summaries ?? {
                background: "",
                appearance: "",
                speech_pattern: "",
                world_setting: "",
                extra_rules: "",
              }),
              [field.summaryKey]: deriveSummary(detailDraft),
            },
          }
        : {}),
    });
    if (await saveRoleWithNormalizedTimezone() && isCurrent()) setDetailField(null);
  };

  const openDeveloperPanel = async () => {
    if (!canManageDeveloper || !currentRole || avatarController.roleEditingLocked) return;
    const isCurrent = captureDeveloperOwner();
    const requestId = Symbol();
    developerRequest.current = requestId;
    setDeveloperPanel({ roleId: routeRoleId, ready: false });
    try {
      const data = await roleApi.fetchPersonality(routeRoleId, runtime.backendPath);
      if (!isCurrent() || developerRequest.current !== requestId) return;
      useRoleStore.setState(({ currentRole: role, loadedSnapshot: snapshot }) => {
        if (role?.role_id !== routeRoleId || snapshot?.role_id !== routeRoleId) return {};
        return {
          currentRole: {
            ...role,
            debug_revision: data.debug_revision,
            base_point: JSON.stringify(role.base_point) === JSON.stringify(snapshot.base_point) ? data.base_point : role.base_point,
            event_deltas: JSON.stringify(role.event_deltas) === JSON.stringify(snapshot.event_deltas) ? data.event_deltas : role.event_deltas,
          },
          loadedSnapshot: { ...snapshot, ...data },
        };
      });
      setDeveloperPanel({ roleId: routeRoleId, ready: true });
    } catch (error) {
      if (isCurrent() && developerRequest.current === requestId) {
        setDeveloperPanel({ roleId: routeRoleId, ready: false, error: errorUserMessage(error, "无法读取角色开发设置") });
      }
    }
  };

  const closeDeveloperPanel = () => {
    if (saving || relationshipDebug.saving) return;
    developerRequest.current = null;
    setDeveloperPanel(null);
  };

  const saveDeveloperAffect = async (field: "base_point" | "event_deltas") => {
    if (!canManageDeveloper || !developerReady || avatarController.roleEditingLocked || relationshipDebug.busy) return;
    const isCurrent = captureDeveloperOwner();
    try {
      if (await saveRole({
        personalityField: field,
        onDeveloperRevisionSaved: currentRole?.shared ? relationshipDebug.advanceRevision : undefined,
      }) && isCurrent()) {
        setToastMsg(field === "base_point" ? "已保存基础人格" : "已保存事件增量", "info");
        if (field === "base_point" && !relationshipDebug.dirty) void relationshipDebug.reload();
      }
    } catch (error) {
      if (isCurrent()) setToastMsg(errorUserMessage(error, "角色开发设置保存失败"), "error");
    }
  };

  const handleIntimacySwitchChange = (nextChecked: boolean) => {
    if (!can("capabilities.manage") || !currentRole || currentRole.archived_at || !nextChecked || !activeRelationshipView || intimacySettingLocked || relationshipSaving) return;
    setRelationshipError("");
    setIsIntimacyEnableConfirmOpen(true);
  };

  const confirmIntimacyEnable = async () => {
    if (!can("capabilities.manage") || !currentRole || currentRole.archived_at || !routeRoleId || !activeRelationshipView || relationshipSaving || intimacySettingLocked) return;
    const requestKey = relationshipRequestKey;
    const isCurrent = captureOwner();
    const requestedRoleId = routeRoleId;
    setRelationshipSaving(true);
    setRelationshipError("");
    try {
      const response = await relationshipApi.enableIntimacy(
        requestedRoleId,
        runtime.backendPath,
        activeRelationshipView.intimacyBoundary,
      );
      if (!isCurrent() || relationshipRequestKeyRef.current !== requestKey) return;
      const nextAllowIntimateRelationship =
        typeof response.allow_intimate_relationship === "boolean"
          ? response.allow_intimate_relationship
          : getAllowIntimateRelationship(response.relationship_policy);
      setRelationshipView({
        key: requestKey,
        policy: response.relationship_policy,
        summary: response.relationship_summary,
        explanation: response.relationship_stage_explanation ?? null,
        health: response.relationship_health,
        intimacyBoundary: response.lineage_id && typeof response.boundary_version === "number"
          ? { lineageId: response.lineage_id, boundaryVersion: response.boundary_version }
          : undefined,
        allowIntimateRelationship: nextAllowIntimateRelationship,
        intimacySettingLocked: response.intimacy_setting_locked === true || nextAllowIntimateRelationship,
      });
      if (!nextAllowIntimateRelationship) {
        setRelationshipError("亲密关系未能开启，请稍后重试。");
        return;
      }
      setIsIntimacyEnableConfirmOpen(false);
      setToastMsg("亲密关系已开启。", "info");
    } catch (error) {
      if (isCurrent() && relationshipRequestKeyRef.current === requestKey) {
        const message = errorUserMessage(error, "亲密关系开启失败，请稍后重试");
        setRelationshipError(message);
        setToastMsg(message, "error");
      }
    } finally {
      if (isCurrent()) setRelationshipSaving(false);
    }
  };

  const detailMeta = useMemo(
    () => TEXT_FIELDS.find((f) => f.key === detailField) ?? null,
    [detailField]
  );

  // 选中的事件
  const selectedEvent = useMemo(
    () => currentRole?.event_deltas.find((item) => item.delta_type === selectedEventType),
    [currentRole?.event_deltas, selectedEventType]
  );

  const selectedEventMeta = useMemo(
    () => EVENT_TYPES.find((item) => item.key === selectedEventType) || EVENT_TYPES[0],
    [selectedEventType]
  );

  // 活跃的事件维度
  const activeEventDimensions = useMemo(
    () => DELTA_DIMENSIONS.filter((dimension) => Math.abs(selectedEvent?.[dimension.key] || 0) >= 0.01),
    [selectedEvent]
  );

  const basePersonalityState = useMemo(
    () => normalizePoint(currentRole?.base_point || undefined, FALLBACK_BASE_POINT),
    [currentRole?.base_point]
  );
  const activeFinalAffectState = finalAffectState && finalAffectState.key === relationshipRequestKey
    ? finalAffectState.point
    : null;
  const finalAffectLoading = finalAffectLoadingKey === relationshipRequestKey;

  // 当前关系状态
  const currentRelationshipState = activeFinalAffectState;

  const relationshipDelta = useMemo(
    () => currentRelationshipState ? diffPoint(currentRelationshipState, basePersonalityState) : null,
    [basePersonalityState, currentRelationshipState]
  );

  const operationToast = localNotice.message || (currentRole ? notice : "");
  const operationTone = localNotice.message ? localNotice.tone : "info";
  const dismissOperationToast = () => {
    if (notice) clearNotice();
    clearLocalNotice();
  };
  const hasRoleImage = currentRole ? Boolean(currentRole.avatar_url || currentRole.portrait_url) : false;
  const roleAvatarUrl = currentRole
    ? currentRole.avatar_url || currentRole.portrait_url || null
    : null;
  const avatarController = useRoleEditAvatarController({ runtime, routeRoleId, currentRole });
  const {
    uploadingAvatar,
    avatarError,
    cropState,
    generatingAvatar,
    avatarBusy,
    handleGenerateAvatar,
    handleUploadRoleReference,
    handleDeleteRoleReference,
    handleDownloadRoleImage,
    handleAvatarFileSelected,
    handleRecropAvatar,
    handleCropCancel,
    handleCropConfirm,
  } = avatarController;
  const roleReferences = useMemo<AppearanceReferenceItem[]>(
    () => {
      const evidenceByUrl = new Map(
        (currentRole?.visual_reference_evidence || []).map((entry) => [entry.url, entry]),
      );
      return (currentRole?.visual_reference_urls || []).map((url, index) => {
        const evidence = evidenceByUrl.get(url);
        return {
          url,
          title: `参考图 ${index + 1}`,
          source: "role",
          evidenceLabel: evidence?.origin === "auto_discovered" ? "已核验来源" : "用户确认",
        };
      });
    },
    [currentRole?.visual_reference_evidence, currentRole?.visual_reference_urls],
  );
  const relationshipWarnings = relationshipHealth?.warnings?.length
    ? relationshipHealth.warnings
    : (relationshipPolicy?.warnings ?? []);

  return { ...avatarController, roleReadStatus, roleReadError, reloadRole, profileChanged, relationshipDebug, TEXT_FIELDS, activeEventDimensions, activeRelationshipView, allowIntimateRelationship, avatarBusy, avatarError, canEndRomantic, closeDetail, closeDeveloperPanel, confirmIntimacyEnable, cropState, currentRelationshipState, currentRole, defaultRoleTimezone, deriveSummary, detailDraft, detailField, detailMeta, devPanelOpen, developerReady, developerError, canManageDeveloper, dismissOperationToast, features, finalAffectLoading, formatSigned, generatingAvatar, handleAvatarFileSelected, handleCropCancel, handleCropConfirm, handleDeleteRoleReference, handleDownloadRoleImage, handleGenerateAvatar, handleIntimacySwitchChange, handleRecropAvatar, handleUploadRoleReference, hasRoleImage, intimacySettingLocked, isFollowingUserTimezone, isIntimacyEnableConfirmOpen, mobileConfigExpanded, mobileRelationshipExpanded, navigate, openDetail, openDeveloperPanel, operationToast, operationTone, relationshipDelta, relationshipError, relationshipLoading, relationshipReloadGeneration, relationshipSaving, relationshipSummary, relationshipSummaryInfo, relationshipWarnings, resetEventDelta, roleAvatarUrl, roleReferences, roleTimezoneDraft, roleTimezoneOptions, routeRoleId, runtime, saveDetail, saveDeveloperAffect, saveRoleWithNormalizedTimezone, saving, selectedEvent, selectedEventMeta, selectedEventType, setDetailDraft, setIsIntimacyEnableConfirmOpen, setMobileConfigExpanded, setMobileRelationshipExpanded, setRelationshipReloadGeneration, setRoleTimezoneDraft, setSelectedEventType, setToastMsg, updateBasePoint, updateCurrentRole, updateEventDelta, uploadingAvatar };
}

export type RoleEditPageViewScope = ReturnType<typeof useRoleEditPageController>;

function ScopedRoleEditPage({ roleId }: { roleId: number }) {
  const scope = useRoleEditPageController(roleId);
  const snapshot = useRoleStore(state => state.loadedSnapshot);
  const account = useAuthStore(state => state.user?.user_id);
  const session = useAuthStore(selectCurrentAuthSessionId);
  const role = scope.currentRole;
  const dirty = scope.relationshipDebug.dirty || Boolean(role && snapshot?.role_id === role.role_id && (
    JSON.stringify(buildRoleSavePayload(role, true, false)) !== JSON.stringify(buildRoleSavePayload(snapshot, true, false))
    || (scope.detailField !== null && scope.detailDraft !== ((role[scope.detailField] as string) ?? ""))
  ));
  const saving = scope.saving || scope.relationshipDebug.saving;
  const pending = dirty || saving;

  useUnsavedChangesScope({
    active: pending,
    saving,
    title: saving ? "正在保存角色资料" : dirty ? "角色资料尚未保存" : "离开角色资料？",
    description: saving ? "请等待保存完成。" : dirty ? "离开后，本次未保存的修改会丢失。" : "角色资料已保存。",
    confirmLabel: dirty ? "放弃并离开" : "继续离开",
    cancelLabel: "保留编辑",
    canProceed: () => {
      const auth = useAuthStore.getState();
      const state = useRoleStore.getState();
      if (state.saving || scope.relationshipDebug.saving) return false;
      return auth.user?.user_id === account && selectCurrentAuthSessionId(auth) === session;
    },
    onDiscard: () => {
      const state = useRoleStore.getState();
      if (dirty && state.currentRole?.role_id === scope.routeRoleId && state.loadedSnapshot?.role_id === scope.routeRoleId) {
        useRoleStore.setState({ currentRole: state.loadedSnapshot });
        scope.setRoleTimezoneDraft(normalizeRoleTimezone(state.loadedSnapshot.role_timezone));
        scope.setDetailDraft("");
        scope.closeDetail();
      }
      scope.relationshipDebug.discard();
    },
  });

  return <RoleEditPageView scope={scope} />;
}
export default function RoleEditPage() {
  const runtime = useAppConfig();
  const { id } = useParams();
  const roleId = useRosterRoleId(Number(id));
  const account = useAuthStore(state => state.user?.user_id);
  const session = useAuthStore(selectCurrentAuthSessionId);
  return <ScopedRoleEditPage key={`${account}:${session}:${runtime.backendPath}:${roleId}`} roleId={roleId} />;
}
