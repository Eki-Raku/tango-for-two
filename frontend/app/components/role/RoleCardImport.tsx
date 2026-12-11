import { FileUp, Loader2, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import { T2Button } from "~/components/ui/t2-button";
import { T2Segment } from "~/components/ui/t2-segment";
import { T2Toast } from "~/components/ui/t2-toast";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { errorUserMessage, isApiError } from "~/lib/api-error";
import { shouldRefreshAuth } from "~/lib/api/core";
import { ROLE_CARD_MAX_BYTES, roleCardApi, type RoleCardAction, type RoleCardPreview, type RoleCardImportResult } from "~/lib/api/role-card";
import { useAuthStore } from "~/stores/authStore";

type Props = { backendPath?: string; enabled: boolean; onCompleted: (result: RoleCardImportResult, name: string) => void };

export function RoleCardImport(props: Props) {
  const accountId = useAuthStore(state => state.user?.user_id);
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  return <ScopedRoleCardImport key={JSON.stringify([accountId, sessionId, props.backendPath, props.enabled])} {...props} />;
}

function ScopedRoleCardImport({ backendPath, enabled, onCompleted }: Props) {
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const captureOwner = useUiRequestOwner(0, backendPath, enabled);
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const operationIds = useRef<Partial<Record<RoleCardAction, string>>>({});
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<RoleCardPreview | null>(null);
  const [action, setAction] = useState<"overwrite" | "copy">("copy");
  const [busy, setBusy] = useState<"preview" | "import" | null>(null);
  const [needsPreview, setNeedsPreview] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (busy || !preview) return;
    const frame = requestAnimationFrame(() => confirmRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [busy, preview]);

  const readPreview = async (selected: File) => {
    if (!enabled || !sessionId || inFlight.current) return;
    if (selected.size > ROLE_CARD_MAX_BYTES) { setError("角色卡不能超过 22 MB"); return; }
    const isCurrent = captureOwner();
    inFlight.current = true;
    setBusy("preview");
    setError("");
    try {
      const result = await roleCardApi.preview(selected, backendPath, { expectedSessionId: sessionId });
      if (!isCurrent()) return;
      operationIds.current = {};
      setFile(selected);
      setPreview(result);
      setAction("copy");
      setNeedsPreview(false);
    } catch (reason) {
      if (isCurrent()) setError(errorUserMessage(reason, "角色卡无法读取，请检查文件"));
    } finally {
      if (isCurrent()) { inFlight.current = false; setBusy(null); }
    }
  };

  const close = () => { if (!inFlight.current) { operationIds.current = {}; setPreview(null); setFile(null); setNeedsPreview(false); } };
  const confirm = async (chosen: RoleCardAction) => {
    if (!enabled || !sessionId || !file || !preview || inFlight.current || needsPreview) return;
    const isCurrent = captureOwner();
    inFlight.current = true;
    setBusy("import");
    setError("");
    try {
      const operationId = operationIds.current[chosen] ??= crypto.randomUUID();
      const result = await roleCardApi.import(file, chosen, preview.target_revision, backendPath, { expectedSessionId: sessionId }, operationId);
      if (!isCurrent()) return;
      operationIds.current = {};
      setPreview(null);
      setFile(null);
      onCompleted(result, preview.name);
    } catch (reason) {
      if (isCurrent()) {
        setNeedsPreview(true);
        setError(isApiError(reason) && shouldRefreshAuth(reason)
          ? "请重新预览角色卡后再确认导入"
          : errorUserMessage(reason, "导入没有完成，请重新预览"));
      }
    } finally {
      if (isCurrent()) { inFlight.current = false; setBusy(null); }
    }
  };

  const duplicate = Boolean(preview?.existing_role);
  const deletedTarget = preview?.target_state === "deleted";
  const confirmAction: RoleCardAction = deletedTarget ? "copy" : duplicate ? action : "create";
  const thumbnail = preview?.portrait_preview?.startsWith("data:image/") ? preview.portrait_preview : undefined;
  return <>
    <input ref={inputRef} type="file" accept=".json,application/json" className="hidden" aria-label="选择角色卡 JSON"
      onChange={event => { const selected = event.target.files?.[0]; event.target.value = ""; if (selected) void readPreview(selected); }} />
    <T2Button ref={triggerRef} variant="outline" disabled={!enabled || Boolean(busy)} onClick={() => inputRef.current?.click()}>
      {busy === "preview" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <FileUp className="size-4" aria-hidden="true" />}导入角色卡
    </T2Button>
    <T2Toast message={error} tone="error" onDismiss={() => setError("")} />
    <ThemedDialog open={enabled && Boolean(preview)} title={deletedTarget ? "原角色已永久删除" : duplicate ? "角色卡已存在" : "导入角色卡"}
      description={deletedTarget ? "这张角色卡对应的原角色已永久删除，无法恢复原身份；可以作为新角色另存副本。" : duplicate ? `已有「${preview?.existing_role?.role_name}」` : undefined}
      busy={Boolean(busy)} returnFocusRef={triggerRef} confirmButtonRef={confirmRef} onClose={close}
      confirmLabel={busy === "import" ? "正在导入" : busy === "preview" ? "正在读取" : needsPreview ? "重新预览" : confirmAction === "create" ? "确认导入" : confirmAction === "copy" ? "另存副本" : "覆盖资料"}
      onConfirm={() => { if (needsPreview && file) void readPreview(file); else void confirm(confirmAction); }}
      secondaryAction={duplicate && !deletedTarget ? <T2Button variant="ghost" disabled={Boolean(busy) || needsPreview} onClick={() => void confirm("skip")}>跳过</T2Button> : undefined}>
      {preview && <div className="grid gap-5">
        <div className="flex items-center gap-4">
          {thumbnail ? <img src={thumbnail} alt={`${preview.name}的半身像`} className="h-28 w-20 shrink-0 rounded-[4px] object-cover" />
            : <div className="flex h-28 w-20 shrink-0 items-center justify-center rounded-[4px] bg-muted"><UserRound aria-hidden="true" className="size-8 text-muted-foreground" /></div>}
          <div className="min-w-0"><h4 className="break-words font-display text-lg">{preview.name}</h4>
            {preview.source_work && <p className="mt-1 break-words text-sm text-muted-foreground">{preview.source_work}</p>}
            <p className="mt-2 text-sm text-muted-foreground">{preview.interaction_mode === "scene" ? "场景互动" : "远程聊天"} · {preview.initial_memory_count} 条卡内初始记忆</p>
          </div>
        </div>
        {duplicate && <>
          <T2Segment value={action} onValueChange={setAction} aria-label="重复角色卡处理"
            options={[{ value: "copy", label: "另存副本", disabled: Boolean(busy) }, { value: "overwrite", label: "覆盖资料", disabled: Boolean(busy) || !preview.can_overwrite }]} />
          <p className="text-sm leading-6 text-muted-foreground">{!preview.can_overwrite ? preview.overwrite_reason || "当前角色不能覆盖，可另存副本。"
            : "覆盖会更新资料与半身像，保留已有方形头像、聊天、记忆和关系。卡内初始记忆仅用于新建或另存副本。"}</p>
        </>}
      </div>}
    </ThemedDialog>
  </>;
}
