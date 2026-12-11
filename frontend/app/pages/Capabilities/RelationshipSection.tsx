import { T2ContextPanel } from "~/components/ui/t2-context-panel";
import { EmotionRadar } from "~/components/ui/emotion-radar";
import { RelationshipCognitionPanel } from "~/components/role/RelationshipCognitionPanel";
import { T2Checkbox } from "~/components/ui/t2-checkbox";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import type { RoleEditPageViewScope } from "../RoleEdit/RoleEdit";
import { useAccess } from "~/features/access/AccessProvider";

export function RelationshipSection({ scope, mode }: { scope: RoleEditPageViewScope; mode: "state" | "boundary" }) {
  const canManage = useAccess().can("capabilities.manage") && Boolean(scope.currentRole && !scope.currentRole.archived_at);
  const { activeRelationshipView, allowIntimateRelationship, confirmIntimacyEnable,
    currentRelationshipState, currentRole, finalAffectLoading, handleIntimacySwitchChange,
    intimacySettingLocked, isIntimacyEnableConfirmOpen, relationshipError, relationshipLoading,
    relationshipSaving, routeRoleId, runtime, setIsIntimacyEnableConfirmOpen, setToastMsg } = scope;
  if (!currentRole) return null;
  if (mode === "state") return <div className="space-y-4">
    <p className="text-sm leading-6">{activeRelationshipView?.explanation?.detail || (relationshipLoading ? "正在读取相处进展…" : "还没有相处进展。")}</p>
    <RelationshipCognitionPanel roleId={routeRoleId} backendPath={runtime.backendPath} enabled={runtime.remoteReady} canManage={canManage} onNotice={setToastMsg} />
    <T2ContextPanel label="查看心情细节">
      {currentRelationshipState ? <div className="flex justify-center text-primary"><EmotionRadar base={currentRelationshipState} size={220} /></div> : <p role="status">{finalAffectLoading ? "正在读取…" : "暂时无法读取心情。"}</p>}
    </T2ContextPanel>
  </div>;
  return <div className="space-y-4">
    <h2 className="text-sm font-semibold">亲密关系</h2>
    <div className="flex items-start justify-between gap-4">
      <div>
        <p className="text-sm">允许形成亲密关系</p>
        <p className="mt-1 text-xs leading-6 text-muted-foreground">
          {intimacySettingLocked ? "已允许形成亲密关系（开启后不可关闭）。" : "开启后关系可随相处发展，且一旦开启不可关闭；暂不开启则保持普通陪伴。"}
        </p>
      </div>
      <T2Checkbox variant="switch" checked={allowIntimateRelationship} onCheckedChange={handleIntimacySwitchChange}
        disabled={!canManage || relationshipLoading || relationshipSaving || !activeRelationshipView || intimacySettingLocked} aria-label="是否允许形成亲密关系" />
    </div>
    {relationshipError && <p role="alert" className="text-sm text-destructive">{relationshipError}</p>}
    <ThemedDialog busy={relationshipSaving} open={isIntimacyEnableConfirmOpen && canManage} title="允许形成亲密关系？" description="允许后关系可随日常相处发展，且一旦开启将不可关闭。"
      confirmLabel={relationshipSaving ? "开启中" : "确认开启"} cancelLabel="暂不开启"
      onClose={() => { if (!relationshipSaving) setIsIntimacyEnableConfirmOpen(false); }} onConfirm={() => void confirmIntimacyEnable()}>
      {relationshipError && <p role="alert" className="text-sm text-destructive">{relationshipError}</p>}
    </ThemedDialog>
  </div>;
}
