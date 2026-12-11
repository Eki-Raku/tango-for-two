import { Download, Loader2 } from "lucide-react";
import { useRef, useState } from "react";
import { T2Button } from "~/components/ui/t2-button";
import { T2Toast } from "~/components/ui/t2-toast";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { errorUserMessage } from "~/lib/api-error";
import { downloadRoleCard, roleCardApi } from "~/lib/api/role-card";
import { useAuthStore } from "~/stores/authStore";

type Props = { roleId: number; roleName: string; backendPath?: string; enabled: boolean; unsaved: boolean };

export function RoleCardExport(props: Props) {
  const accountId = useAuthStore(state => state.user?.user_id);
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  return <ScopedRoleCardExport key={JSON.stringify([accountId, sessionId, props.backendPath, props.roleId, props.enabled])} {...props} />;
}

function ScopedRoleCardExport({ roleId, roleName, backendPath, enabled, unsaved }: Props) {
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const captureOwner = useUiRequestOwner(roleId, backendPath, enabled);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const exportCard = async () => {
    if (!enabled || !sessionId || inFlight.current) return;
    if (unsaved) { setError("请先保存资料再导出"); return; }
    const isCurrent = captureOwner();
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const card = await roleCardApi.export(roleId, backendPath, { expectedSessionId: sessionId });
      if (isCurrent()) await downloadRoleCard(card, roleName, isCurrent);
    } catch (reason) {
      if (isCurrent()) setError(errorUserMessage(reason, "角色卡导出失败"));
    } finally {
      if (isCurrent()) { inFlight.current = false; setBusy(false); }
    }
  };
  return <>
    <T2Button variant="ghost" size="sm" disabled={!enabled || busy} aria-disabled={unsaved || undefined} title={unsaved ? "请先保存资料再导出" : undefined} onClick={() => void exportCard()}>
      {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : <Download className="size-3.5" aria-hidden="true" />}导出角色卡
    </T2Button>
    <T2Toast message={error} tone={error === "请先保存资料再导出" ? "info" : "error"} onDismiss={() => setError("")} />
  </>;
}
