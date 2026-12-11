import { useSceneNavigate } from "~/components/transition/SceneCut";
import { rememberStartedAvatarTask } from "~/hooks/useAvatarGenerationTasks";
import { AccessActions } from "~/features/access/AccessActions";
import { useAccess } from "~/features/access/AccessProvider";
import { flattenMenus } from "~/features/access/accessPolicy";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { useGuide } from "~/features/onboarding/GuideProvider";

import { T2Toast } from "~/components/ui/t2-toast";
import { T2Button } from "~/components/ui/t2-button";
import { usePanelFade } from "~/components/transition/usePanelFade";
import { SceneReady } from "~/components/transition/SceneCut";
import { useAppConfig } from "~/hooks/useAppConfig";
import { createAccountOwnerKey, createAccountSessionKey, selectCurrentAuthSessionId } from "~/lib/account-scope";
import { useRoleStore } from "~/stores/roleStore";
import { selectAuthUser, useAuthStore } from "~/stores/authStore";

import DiscardDraftDialog from "./components/DiscardDraftDialog";
import ReturnGuardDialog from "./components/ReturnGuardDialog";
import WorkshopProgressBar from "./WorkshopProgressBar";
import WorkshopProgressOverlay from "./components/WorkshopProgressOverlay";
import { confirmCreatedRole, workshopApi } from "./api";
import { generateCreationToken } from "./draftStore";
import { useWorkshopRestoration } from "./hooks/useWorkshopRestoration";
import { TaskRecoveryNotice } from "./components/TaskRecoveryNotice";
import { canSkipWorkshopSearch, resolveWorkshopError, type ResolvedError } from "./errorMessages";
import { applyAction, isProfileComplete } from "./cursorReducer";
import type { CursorAction, FieldState } from "./cursorReducer";
import { computeProfileHash } from "./hashUtils";
import { createWorkshopProfileActions } from "./workshopProfileActions";
import { useWorkshopDraft } from "./hooks/useWorkshopDraft";
import { useWorkshopTask } from "./hooks/useWorkshopTask";
import { useMemorySupplement } from "./hooks/useMemorySupplement";
import { useStep3MemoryActions } from "./hooks/useStep3MemoryActions";
import { useWorkshopTaskOutcome, type WorkshopPendingIntent } from "./hooks/useWorkshopTaskOutcome";
import { resetDraftToStage1 } from "./workshopDraftReset";
import { buildWorkshopCreatePayload, profileFromDraft } from "./workshopCreatePayload";
import { findWorkshopCreatedDestination, resolveWorkshopExitTarget } from "./workshopExitTarget";
import Step1Collect from "./stages/Step1Collect";
import Step2Profile from "./stages/Step2Profile";
import Step3Memory from "./stages/Step3Memory";
import type { FieldKey, WorkshopActiveTask, WorkshopRoleInput } from "./types";
import { useWorkshopStickerLibrary } from "./hooks/useWorkshopStickerLibrary";
import { readCachedWaitingTips, writeCachedWaitingTips, type WorkshopWaitingTip } from "./progressOverlayCopy";

export default function WorkshopShell() {
  const config = useAppConfig();
  const user = useAuthStore(selectAuthUser);
  const authSessionId = useAuthStore(selectCurrentAuthSessionId);
  const accountOwnerKey = createAccountOwnerKey({ backendPath: config.backendPath, accountId: user?.user_id });
  const accountSessionKey = createAccountSessionKey({
    backendPath: config.backendPath,
    accountId: user?.user_id,
    sessionId: authSessionId,
  });
  if (!accountOwnerKey || !accountSessionKey) return null;
  return <ScopedWorkshopShell key={accountSessionKey} accountOwnerKey={accountOwnerKey} />;
}

function ScopedWorkshopShell({ accountOwnerKey }: { accountOwnerKey: string }) {
  const access = useAccess();
  const accessRef = useRef(access);
  accessRef.current = access;
  const canGenerate = access.can("workshop.generate");
  const guide = useGuide();
  const navigate = useSceneNavigate();
  const location = useLocation();
  const config = useAppConfig();
  const allowedExit = [resolveWorkshopExitTarget(location.state), "/roles", "/chat",
    ...flattenMenus(access.snapshot?.menus ?? []).map(menu => menu.path)]
    .find(path => !path.includes("/:") && path !== "/workshop" && access.canVisit(path));
  const workshopExitLabel = allowedExit === "/chat" ? "返回联络" : allowedExit === "/roles" ? "返回角色列表" : "退出工坊";

  const { draft, setDraft, persist, hasPersistedDraft, storageAvailable, ready: draftReady, resetDraft } =
    useWorkshopDraft(accountOwnerKey);

  const stickerLibrary = useWorkshopStickerLibrary(config.backendPath, draftReady && draft.stage === 3 && canGenerate
    && access.can("chat.view") && access.can("chat.stickers.view"));
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  const [waitingTips, setWaitingTips] = useState<readonly WorkshopWaitingTip[]>(() => readCachedWaitingTips());
  useEffect(() => {
    if (!config.backendPath) return;
    const controller = new AbortController();
    void workshopApi.fetchWaitingTips(config.backendPath, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted && Array.isArray(res?.items)) {
          setWaitingTips(writeCachedWaitingTips(res.items, typeof res.version === "string" ? res.version : undefined));
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [config.backendPath]);
  const [discardOpen, setDiscardOpen] = useState(false);
  // 创建与激活完成前保持按钮锁定，避免重复提交。
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState(false);
  const [error, setError] = useState<(ResolvedError & { fromCreation?: boolean }) | null>(null);
  const showCreationError = useCallback((reason: unknown) => {
    const resolved = resolveWorkshopError(reason);
    setError({ ...resolved, fromCreation: true, message: resolved.code === "COMMON-9007"
      ? "这份草稿创建的角色已删除，设定已保留。可以重新创建角色。"
      : resolved.message });
  }, []);
  const [pendingReset, setPendingReset] = useState<null | { message: string; action: () => void; confirmLabel?: string }>(null);
  useEffect(() => {
    if (!canGenerate) { setPendingReset(null); setDiscardOpen(false); }
  }, [canGenerate]);
  const storageWarning = storageAvailable ? null : "这次进度留不住，先别刷新页面";

  const draftRef = useRef(draft);
  draftRef.current = draft;

  const handlePermanentTaskError = useCallback(
    (failedTaskId: string, message: string) => {
      if (draftRef.current.activeTask?.taskId === failedTaskId) {
        setDraft({ ...draftRef.current, activeTask: null });
        setPendingIntent(null);
        setError({ code: "WS-1101", message });
      }
    },
    [setDraft],
  );

  const task = useWorkshopTask(workshopApi, {
    onPermanentError: handlePermanentTaskError,
    scopeKey: draft.creationToken,
  });

  const [pendingIntent, setPendingIntent] = useState<WorkshopPendingIntent>(null);

  const intentRef = useRef(pendingIntent);
  intentRef.current = pendingIntent;
  const workflowRef = useRef<HTMLDivElement | null>(null);

  const { resume } = task;
  const resumeActiveTask = useCallback(async (active: WorkshopActiveTask) => {
    const result = await resume(active.taskId, active.taskKind);
    if (result.permanentError && !result.authorizationError) {
      handlePermanentTaskError(active.taskId, result.error ?? "任务不存在或已过期，请重新开始");
    }
  }, [resume, handlePermanentTaskError]);

  const restoration = useWorkshopRestoration({ recoveryTaskId: new URLSearchParams(location.search).get("task_id") || "",
    backendPath: config.backendPath, draftReady, draftRef, hasPersistedDraft, task, setDraft, resetDraft,
    setPendingIntent, setError, showCreationError, setDiscardOpen, resumeActiveTask });

  const busy = restoration.loading || Boolean(restoration.pendingRecovery) ||
    task.isStarting ||
    task.isResuming ||
    (Boolean(task.state.taskId) &&
      !task.isTerminal &&
      !task.state.localCancelRequested);

  const supplement = useMemorySupplement({ task, draftRef, busy, setDraft, persist, setPendingIntent, setError });
  const supplementBusy = supplement.starting || (pendingIntent?.kind === "memory-append" && busy);

  // 任务终态处置与本地取消收尾统一由 useWorkshopTaskOutcome 承担。
  useWorkshopTaskOutcome({ task, draftRef, intentRef, setDraft, setError, setPendingIntent });

  function reportStartFailure(message: string | null) {
    if (message === "stale") return;
    if (message) setError({ code: "WS-9000", message });
    setPendingIntent(null);
  }

  // ---------- Step 1 → 2 ----------
  async function startStep1(input: WorkshopRoleInput & { skipSearch?: boolean }) {
    if (!accessRef.current.can("workshop.generate") || busy) return;
    setError(null);
    const intent: WorkshopPendingIntent = { kind: "profile", input };
    setDraft({
      ...draftRef.current,
      name: input.name,
      sourceWork: input.sourceWork,
      immersion: input.immersion,
      activeTask: null,
    });
    setPendingIntent(intent);
    const result = await task.startProfile(input);
    if (result.taskId === null) {
      reportStartFailure(result.error);
      return;
    }
    setDraft({
      ...draftRef.current,
      name: input.name,
      sourceWork: input.sourceWork,
      immersion: input.immersion,
      activeTask: { taskId: result.taskId, taskKind: "profile", intent },
    });
  }

  const candidates = draft.step1Result?.candidatesByField ?? null;
  const summaries = draft.step1Result?.summariesByField ?? null;
  const fieldOutcomes = draft.step1Result?.fieldOutcomes ?? null;
  const fieldState: FieldState | null = candidates
    ? { cursors: draft.step2.cursors, selections: draft.step2.selections }
    : null;

  function dispatch(action: CursorAction) {
    if (!candidates || !fieldState) return;
    const next = applyAction(fieldState, candidates, action, summaries ?? undefined);
    setDraft({ ...draft, step2: { cursors: next.cursors, selections: next.selections } });
  }

  function skipInitialMemories() {
    if (busy || !fieldState || !isProfileComplete(fieldState)) return;
    setDraft({
      ...draft,
      stage: 3,
      step3Result: { ...(draft.step3Result ?? { memoryCandidates: [], seedTagsInitial: [] }),
        profileHash: computeProfileHash(profileFromDraft(draft)) },
    });
  }

  async function advanceToStep3() {
    if (busy) return;
    if (!candidates || !fieldState || !isProfileComplete(fieldState)) return;
    const profile = profileFromDraft(draft);
    const profileHash = computeProfileHash(profile);

    if (draft.step3Result && draft.step3Result.profileHash === profileHash) {
      setDraft({ ...draft, stage: 3 });
      return;
    }

    if (draft.step3Result && draft.step3Result.profileHash !== profileHash) {
      setPendingReset({
        message: "设定已修改。按新设定补充记忆候选，并保留当前草稿？",
        confirmLabel: "补充候选",
        action: () => {
          void fetchMemoryCandidates(profile, profileHash);
        },
      });
      return;
    }

    await fetchMemoryCandidates(profile, profileHash);
  }

  async function fetchMemoryCandidates(profile: Record<FieldKey, string>, profileHash: string) {
    if (!accessRef.current.can("workshop.generate") || busy) return;
    setError(null);
    const intent: WorkshopPendingIntent = { kind: "memory", profile, profileHash };
    setPendingIntent(intent);
    const result = await task.startMemory({
      name: draft.name,
      sourceWork: draft.sourceWork,
      immersion: draft.immersion,
      profile,
    });
    if (result.taskId === null) {
      reportStartFailure(result.error);
      return;
    }
    setDraft({
      ...draftRef.current,
      activeTask: { taskId: result.taskId, taskKind: "memory", intent },
    });
  }

  const { regenerateField, uploadAppearanceReference, deleteAppearanceReference } =
    createWorkshopProfileActions({
      accessRef, aliveRef, draft, draftRef, busy, task, setDraft, setError, setPendingIntent, reportStartFailure,
    });

  function recreateRole() {
    if (creating || busy || supplement.starting) return;
    const next = { ...draftRef.current, creationToken: generateCreationToken(), creationReceipt: null };
    draftRef.current = next;
    setDraft(next);
    void createRole();
  }

  async function createRole(cancelSupplement = false) {
    if (!accessRef.current.can("workshop.generate") || creating || ((busy || supplement.starting) && !(cancelSupplement && supplementBusy))) return;
    if (cancelSupplement && supplementBusy) supplement.cancel();

    let currentDraft = draftRef.current;
    if (!currentDraft.creationToken) {
      currentDraft = { ...currentDraft, creationToken: generateCreationToken() };
    }
    draftRef.current = currentDraft;
    setDraft(currentDraft);

    const existingReceipt = currentDraft.creationReceipt;
    let id: number;
    let name: string;
    let avatarTaskStarted = Boolean(existingReceipt?.avatarTaskId);
    let avatarStartUnconfirmed = Boolean(existingReceipt?.avatarStartUnconfirmed);

    if (existingReceipt) {
      setCreating(true);
      id = existingReceipt.characterId;
      name = existingReceipt.name;
      try {
        await confirmCreatedRole(id, config.backendPath);
        if (!aliveRef.current || draftRef.current.creationToken !== currentDraft.creationToken) return;
      } catch (reason) {
        if (aliveRef.current) { setCreating(false); showCreationError(reason); }
        return;
      }
    } else {
      const payload = buildWorkshopCreatePayload(currentDraft, stickerLibrary.references);
      if (!payload) return;
      setError(null);
      setCreating(true);
      try {
        const env = await workshopApi.create(payload);
        if (!aliveRef.current || draftRef.current.creationToken !== currentDraft.creationToken) return;
        if (env.status !== "ok") {
          setCreating(false);
          showCreationError(env);
          return;
        }
        id = env.data.character_id;
        name = env.data.name;
        avatarTaskStarted = Boolean(env.data.avatar_task?.task_id);
        avatarStartUnconfirmed = env.data.avatar_start_unconfirmed === true;
        if (env.data.avatar_task?.task_id) rememberStartedAvatarTask(env.data.avatar_task.task_id);
        const nextDraft = { ...draftRef.current, creationReceipt: { characterId: id, name, avatarTaskId: env.data.avatar_task?.task_id || null, avatarStartUnconfirmed } };
        draftRef.current = nextDraft;
        setDraft(nextDraft);
      } catch (ex) {
        if (aliveRef.current) { setCreating(false); showCreationError(ex); }
        return;
      }
    }

    if (!aliveRef.current) return;
    if (accessRef.current.canVisit("/chat")) {
      try {
        await useRoleStore.getState().activateRole(id, config.backendPath);
      } catch {
        if (!aliveRef.current) return;
        setCreating(false);
        setError({ code: "WS-4001", message: "角色已创建，当前角色切换失败，请重试。" });
        return;
      }
    }
    if (!aliveRef.current) return;
    resetDraft();
    guide?.roleCreated();
    setCreating(false);
    const destination = findWorkshopCreatedDestination(accessRef.current, id);
    if (destination) navigate(destination, { state: { justCreatedName: name, avatarTaskStarted, avatarStartUnconfirmed } });
    else setCreated(true);
  }

  function onDotClick(stage: 1 | 2 | 3) {
    if (!canGenerate || creating || (busy && !supplementBusy)) return;
    if (stage >= draft.stage) return;
    if (stage === 1 && draft.stage > 1) {
      setPendingReset({
        message: "返回上一步，已写好的设定和选择会清空。继续吗？",
        action: () => {
          if (supplementBusy) supplement.cancel();
          setDraft(resetDraftToStage1(draftRef.current));
        },
      });
      return;
    }
    if (stage === 2 && draft.stage === 3) {
      if (supplementBusy) supplement.cancel();
      setDraft({ ...draftRef.current, activeTask: null, stage: 2 });
    }
  }

  const { onMove, onCandidateEdit, onCandidateAdd, onCandidateDelete } =
    useStep3MemoryActions({ draft, setDraft });

  function onClose() {
    if (!allowedExit || !accessRef.current.canVisit(allowedExit)) return;
    if (supplementBusy && accessRef.current.can("workshop.generate")) supplement.cancel();
    navigate(allowedExit, { replace: true });
  }

  usePanelFade(workflowRef, draft.stage, '[data-workflow-motion="item"]');

  const reportWorkshopStage = guide?.workshopStage;
  useEffect(() => {
    if (draftReady && !restoration.loading && !busy && !creating && !created) reportWorkshopStage?.(draft.stage);
  }, [draftReady, restoration.loading, busy, creating, created, draft.stage, reportWorkshopStage]);

  if (!draftReady || restoration.loading) {
    return <div className="workshop-shell" aria-busy="true" aria-label="正在恢复工坊进度"><SceneReady state="pending" /></div>;
  }

  return (
    <div
      ref={workflowRef}
      className="workshop-shell"
      data-guide-busy={busy || creating ? "true" : undefined}
      data-workflow-motion="scope"
      data-workflow-phase={draft.stage === 3 ? "async-complete" : "workshop-step"}
    >
      <SceneReady state="ready" />
      <WorkshopProgressBar
        currentStage={draft.stage}
        navigationDisabled={!canGenerate || created || creating || (busy && !supplementBusy)}
        onDotClick={onDotClick}
        onClose={allowedExit ? onClose : undefined}
        exitLabel={workshopExitLabel}
      />

      <TaskRecoveryNotice restoration={restoration} />
      {task.state.pollProblem && !task.state.localCancelRequested && <div className="workshop-warning-banner" role="status">
        <p>{task.state.pollProblem} 当前草稿和任务已保留。</p>
        <T2Button type="button" variant="outline" disabled={!canGenerate} onClick={() => {
          const active = draftRef.current.activeTask;
          if (active) void resumeActiveTask(active);
        }}>重试读取进度</T2Button>
      </div>}
      {busy && task.state.taskId && !task.envelope && !task.state.pollProblem &&
        <div className="workshop-warning-banner" role="status">正在读取原任务进度…</div>}
      {task.cancelReceipt && <div className="workshop-warning-banner" role="status">
        <p>{task.cancelReceipt.message}</p>
        {access.canVisit("/tasks") && <T2Button type="button" variant="link" onClick={() => navigate("/tasks")}>前往任务中心</T2Button>}
        <T2Button type="button" variant="ghost" onClick={task.dismissCancelReceipt} aria-label="关闭取消提示">关闭</T2Button>
      </div>}
      {storageWarning && <div className="workshop-warning-banner">{storageWarning}</div>}

      <AccessActions permission="workshop.generate">
      {created ? <div className="grid justify-items-center gap-4 py-12"><p role="status">角色已创建</p>{canGenerate && <T2Button variant="outline" onClick={() => setCreated(false)}>继续创建</T2Button>}</div> : <div data-workflow-motion="item">
        {draft.stage === 1 && (
          <Step1Collect
            initialName={draft.name}
            initialSourceWork={draft.sourceWork}
            initialImmersion={draft.immersion}
            onDraftChange={(input) => setDraft({ ...draftRef.current, ...input })}
            onSubmit={startStep1}
            busy={busy}
            searchBlocked={canSkipWorkshopSearch(error)}
          />
        )}
        {draft.stage === 2 && candidates && fieldState && fieldOutcomes && (
          <Step2Profile key={draft.creationToken}
            state={fieldState}
            outcomes={fieldOutcomes}
            warnings={draft.step1Result?.warnings}
            dispatch={dispatch}
            onAdvance={advanceToStep3}
            onSkipMemories={skipInitialMemories}
            hasMemoryDraft={Boolean(draft.step3Result)}
            reuseMemories={Boolean(draft.step3Result && draft.step3Result.profileHash === computeProfileHash(profileFromDraft(draft)))}
            backendPath={config.backendPath}
            referenceImages={draft.referenceImages}
            onRegenerateField={regenerateField}
            onUploadReference={uploadAppearanceReference}
            onDeleteReference={deleteAppearanceReference}
            busy={busy}
          />
        )}
        {draft.stage === 3 && draft.step3Result && (
          <Step3Memory
            warnings={draft.step3Result?.warnings}
            generationBusy={supplementBusy}
            generationNotice={!supplementBusy && error?.code === "MEMORY_SUPPLEMENT_EMPTY" ? error.message : undefined}
            generationError={error?.code !== "MEMORY_SUPPLEMENT_EMPTY" && !supplementBusy && !error?.fromCreation && error?.code !== "WS-4001" ? error?.message : undefined}
            lastGeneratedId={draft.step3Result.lastGeneratedMemoryId}
            onGenerate={() => { if (accessRef.current.can("workshop.generate")) void supplement.generate(); }}
            onCancelGenerate={supplement.cancel}
            name={draft.name}
            sourceWork={draft.sourceWork}
            candidates={draft.step3Result.memoryCandidates}
            selectedIds={draft.step3.selectedMemoryIds}
            onMove={onMove}
            onCandidateEdit={onCandidateEdit}
            onCandidateAdd={onCandidateAdd}
            onCandidateDelete={onCandidateDelete}
            seedTags={draft.step3.seedTags}
            onSeedTagsChange={(seedTags) => {
              const current = draftRef.current;
              const next = { ...current, step3: { ...current.step3, seedTags } };
              draftRef.current = next;
              setDraft(next);
            }}
            stickerReferences={stickerLibrary.references}
            stickerLibraryStatus={stickerLibrary.status}
            onReloadStickerLibrary={stickerLibrary.reload}
            selectedStickerUrls={draft.step3.selectedStickerUrls}
            backendPath={config.backendPath}
            onStickerSelectionChange={(selectedStickerUrls) =>
              setDraft({ ...draft, step3: { ...draft.step3, selectedStickerUrls } })
            }
            generateAvatar={draft.step3.generateAvatar}
            onGenerateAvatarChange={(next) => setDraft({ ...draft, step3: { ...draft.step3, generateAvatar: next } })}
            allowIntimateRelationship={draft.step3.allowIntimateRelationship}
            onAllowIntimateRelationshipChange={(next) =>
              setDraft({ ...draft, step3: { ...draft.step3, allowIntimateRelationship: next } })
            }
            busy={creating}
            onCreate={() => supplementBusy ? setPendingReset({
              message: `记忆仍在生成。停止等待并使用当前已选 ${draft.step3.selectedMemoryIds.length} 条创建？生成中的候选不会加入角色。`,
              action: () => { void createRole(true); }, confirmLabel: "停止等待并创建",
            }) : void createRole()}
          />
        )}
      </div>}

      </AccessActions>
      <T2Toast
        message={error?.code === "MEMORY_SUPPLEMENT_EMPTY" ? "" : error?.message ?? ""}
        detail={error?.code === "MEMORY_SUPPLEMENT_EMPTY" ? undefined : error?.detail}
        tone="error"
        durationMs={0}
        onDismiss={() => setError(null)}
        action={error?.fromCreation && error.code === "COMMON-9007" && draft.stage === 3
          ? { label: "重新创建", onClick: recreateRole } : undefined}
      />
      <WorkshopProgressOverlay
        envelope={pendingIntent?.kind === "memory-append" || task.state.pollProblem ? null : task.envelope}
        field={draft.activeTask?.intent?.kind === "field" ? draft.activeTask.intent.field : undefined}
        waitingTips={waitingTips}
        cancelling={task.effectiveState === "cancelling"}
        skipSearchVisible={Boolean(draft.sourceWork.trim()) && task.skipSearchVisible}
        cancelEnabled={canGenerate && task.cancelEnabled}
        skipSearchEnabled={canGenerate && task.skipSearchEnabled}
        progressPct={task.progressPct}
        onCancel={() => {
          if (!accessRef.current.can("workshop.generate")) return;
          void task.cancel();
        }}
        onSkipSearch={() => {
          if (!accessRef.current.can("workshop.generate")) return;
          setError(null);
          void task.skipSearch().then(message => {
            if (message) setError({ code: "WS-9000", message });
          });
        }}
      />
      <DiscardDraftDialog
        open={canGenerate && discardOpen}
        onContinue={() => setDiscardOpen(false)}
        onDiscard={() => {
          if (!accessRef.current.can("workshop.generate")) return;
          supplement.cancel();
          task.reset();
          setPendingIntent(null);
          resetDraft();
          setDiscardOpen(false);
        }}
        draftSummary={draft.name ? `${draft.name} · 第 ${draft.stage} 步` : undefined}
      />
      <ReturnGuardDialog
        open={canGenerate && pendingReset !== null}
        message={pendingReset?.message ?? ""}
        confirmLabel={pendingReset?.confirmLabel}
        onCancel={() => setPendingReset(null)}
        onConfirm={() => {
          if (!accessRef.current.can("workshop.generate")) return;
          pendingReset?.action();
          setPendingReset(null);
        }}
      />
    </div>
  );
}
