import { BellOff, Loader2, ShieldCheck } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { ThemedDialog } from "~/components/ui/themed-dialog";
import { T2Button } from "~/components/ui/t2-button";
import {
  canPauseProactiveContact,
  lifecycleImpactItems,
} from "~/features/relationship/relationshipLifecycleDomain";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { errorUserMessage } from "~/lib/api-error";
import {
  relationshipLifecycleApi,
  type RelationshipLifecyclePreview,
  type RelationshipLifecycleResult,
} from "~/lib/api/relationship-lifecycle";
import { useAuthStore } from "~/stores/authStore";


type PauseProactiveLifecycleActionProps = {
  roleId: number;
  roleName: string;
  backendPath?: string;
  enabled: boolean;
  proactiveEnabled: boolean | null | undefined;
  onCompleted: (result: RelationshipLifecycleResult) => void;
};


export function PauseProactiveLifecycleAction({
  roleId,
  roleName,
  backendPath,
  enabled,
  proactiveEnabled,
  onCompleted,
}: PauseProactiveLifecycleActionProps) {
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const [preview, setPreview] = useState<RelationshipLifecyclePreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState("");
  const impacts = useMemo(
    () => preview ? lifecycleImpactItems("pause_proactive", preview.impact_items) : [],
    [preview],
  );

  useEffect(() => {
    setPreview(null);
    setError("");
  }, [backendPath, proactiveEnabled, roleId, sessionId]);

  if (!canPauseProactiveContact(proactiveEnabled)) return null;

  const requestPreview = async () => {
    if (!enabled || loadingPreview || executing || !sessionId) return;
    setLoadingPreview(true);
    setError("");
    try {
      const next = await relationshipLifecycleApi.previewPauseProactive(
        roleId,
        { expectedSessionId: sessionId },
        backendPath,
      );
      const nextImpacts = lifecycleImpactItems("pause_proactive", next.impact_items);
      if (next.op !== "pause_proactive" || nextImpacts.length !== 4 || !next.confirmation_token) {
        setError("影响预览不完整，请刷新后重试。");
        return;
      }
      setPreview(next);
    } catch (reason) {
      setError(errorUserMessage(reason, "主动联系影响预览失败，请稍后重试"));
    } finally {
      setLoadingPreview(false);
    }
  };

  const closePreview = () => {
    if (executing) return;
    setPreview(null);
    setError("");
  };

  const confirm = async () => {
    if (!preview || executing || !sessionId) return;
    setExecuting(true);
    setError("");
    try {
      const result = await relationshipLifecycleApi.execute(
        preview.task_id,
        preview.confirmation_token,
        { expectedSessionId: sessionId },
        backendPath,
      );
      setPreview(null);
      onCompleted(result);
    } catch (reason) {
      setError(errorUserMessage(reason, "暂停主动联系失败，请重新预览后再试"));
    } finally {
      setExecuting(false);
    }
  };

  return (
    <>
      <T2Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={!enabled || loadingPreview || executing}
        onClick={() => void requestPreview()}
        className="justify-start px-3 text-muted-foreground hover:text-foreground"
      >
        {loadingPreview ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <BellOff className="size-4" aria-hidden="true" />}
        {loadingPreview ? "读取影响" : "先别主动联系我"}
      </T2Button>
      {error && !preview ? <p role="alert" className="px-3 text-xs leading-6 text-destructive">{error}</p> : null}

      <ThemedDialog
        open={Boolean(preview)}
        title={`暂停${roleName || "TA"}的主动联系？`}
        description="确认后只会暂停主动联系；历史内容和关系状态都不会改变。"
        confirmLabel={executing ? "处理中" : "确认暂停"}
        cancelLabel="保持现在的设置"
        icon={<ShieldCheck className="size-6" aria-hidden="true" />}
        busy={executing}
        onClose={closePreview}
        onConfirm={() => void confirm()}
      >
        <div className="grid gap-2">
          {impacts.map((item) => (
            <div key={item.effect} className="surface-quiet rounded-[var(--surface-radius-field)] p-3">
              <p className="text-sm font-medium text-foreground">{item.title}</p>
              <p className="mt-1 text-xs leading-6 text-muted-foreground">{item.detail}</p>
            </div>
          ))}
        </div>
        {preview && impacts.length === 4 ? (
          <p className="mt-3 text-xs leading-6 text-muted-foreground">本次预览 10 分钟内有效，只能确认一次。</p>
        ) : null}
        {error ? <p role="alert" className="mt-3 text-xs leading-6 text-destructive">{error}</p> : null}
      </ThemedDialog>
    </>
  );
}
