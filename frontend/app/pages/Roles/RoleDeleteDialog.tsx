import { useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import { T2Button } from "~/components/ui/t2-button";
import { roleApi, type RoleDeletionConfirmation } from "~/lib/api/role";
import { errorUserMessage } from "~/lib/api-error";

const WAIT_SECONDS = 10;

export function RoleDeleteDialog({ roleId, roleName, shared, backendPath, sessionId, onClose, onDelete }: {
  roleId: number;
  roleName: string;
  shared: boolean;
  backendPath: string;
  sessionId: string;
  onClose: () => void;
  onDelete: (confirmation: RoleDeletionConfirmation | null) => Promise<boolean>;
}) {
  const proof = useRef<RoleDeletionConfirmation | null>(null);
  const deadline = useRef(Infinity);
  const inFlight = useRef(false);
  const closed = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const [seconds, setSeconds] = useState(WAIT_SECONDS);
  const [ready, setReady] = useState(false);
  const [prepareFailed, setPrepareFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    closed.current = false;
    setReady(false);
    setPrepareFailed(false);
    setError("");
    setSeconds(WAIT_SECONDS);
    deadline.current = Infinity;
    async function prepare() {
      try {
        if (!current) return;
        const result = shared ? await roleApi.prepareDeletion(roleId, backendPath, sessionId) : null;
        if (!current) {
          if (result) void roleApi.cancelDeletion(result, backendPath, sessionId).catch(() => {});
          return;
        }
        const previous = proof.current;
        proof.current = result;
        if (previous) void roleApi.cancelDeletion(previous, backendPath, sessionId).catch(() => {});
        const waitTotal = Math.max(result?.wait_seconds ?? WAIT_SECONDS, WAIT_SECONDS);
        deadline.current = performance.now() + waitTotal * 1000;
        setSeconds(waitTotal);
        setReady(true);
      } catch (reason) {
        if (current) {
          setPrepareFailed(true);
          setError(errorUserMessage(reason, "无法取得删除确认，请检查网络后重试。"));
        }
      }
    }
    queueMicrotask(() => void prepare());
    const timer = window.setInterval(() => {
      if (!Number.isFinite(deadline.current)) return;
      setSeconds(Math.max(0, Math.ceil((deadline.current - performance.now()) / 1000)));
    }, 100);
    return () => {
      current = false;
      closed.current = true;
      window.clearInterval(timer);
      const confirmation = proof.current;
      proof.current = null;
      if (confirmation) void roleApi.cancelDeletion(confirmation, backendPath, sessionId).catch(() => {});
    };
  }, [roleId, shared, backendPath, sessionId, attempt]);

  const confirm = async () => {
    if (closed.current || !ready || performance.now() < deadline.current || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      if (await onDelete(proof.current)) {
        proof.current = null;
        onClose();
      }
    } catch (reason) {
      if (!closed.current) {
        setError(typeof reason === "string" ? reason : errorUserMessage(reason, "无法确认删除结果，请联网后重试。"));
      }
    } finally {
      inFlight.current = false;
      if (!closed.current) setBusy(false);
    }
  };

  const confirmLabel = busy
    ? "删除中…"
    : !ready
      ? "准备中…"
      : seconds > 0
        ? `确认删除 (${seconds}s)`
        : "确认删除";

  return <ThemedDialog open busy={busy} title="删除角色" destructiveConfirm
    description={`「${roleName}」以及相关聊天、记忆、日程、日记、关系和仅属于这个角色的图片将永久删除，无法恢复。`}
    confirmLabel={confirmLabel} confirmDisabled={!ready || seconds > 0}
    secondaryAction={prepareFailed ? (
      <T2Button type="button" variant="outline" disabled={busy} onClick={() => setAttempt(v => v + 1)}>
        重新连接
      </T2Button>
    ) : undefined}
    icon={<Trash2 className="size-5 text-destructive" />} onConfirm={() => void confirm()} onClose={onClose}>
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> :
      <p className="text-sm text-muted-foreground">
        {!ready ? "正在连接服务…" : seconds > 0 ? `为防止误删，请等待 ${seconds} 秒后确认。` : "点击「确认删除」后永久生效。"}
      </p>}
  </ThemedDialog>;
}
