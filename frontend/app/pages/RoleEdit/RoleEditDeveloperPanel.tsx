/**
 * 角色编辑 · 开发者面板内容。
 *
 * 职责：渲染开发者面板（Layer 1 基础人格 / Layer 2 当前关系层 / Layer 3 事件增量）
 *       的只读与调试交互，属于 RoleEditView 的纯展示子块。
 * 边界：仅消费 RoleEditPageViewScope（主视图 scope 透传），不持有任何状态、不发起请求；
 *       所有写操作经 scope 上的处理函数回传主控制器。
 * 依赖方向：主模块 RoleEdit.tsx 以类型方式被本模块引用（import type），运行时零环；
 *       本模块由 RoleEditView.tsx 以运行时方式导入。
 * 自 RoleEditView.tsx 顺序保真迁出（JSX 与命名保持不变）。
 */

import { RotateCcw, Save } from "lucide-react";
import { T2Select } from "~/components/ui/t2-select";
import { T2Button } from "~/components/ui/t2-button";
import { Slider } from "~/components/ui/slider";
import { useRoleStore } from "~/stores/roleStore";
import { BASE_DIMENSIONS, DELTA_DIMENSIONS, EVENT_TYPES, type EventType } from "~/stores";
import type { RoleEditPageViewScope } from "./RoleEdit";

/**
 * 开发者面板的内部内容（不含 ThemedDialog 外壳），由 RoleEditView 在对话框内挂载。
 */
export function RoleEditDeveloperPanel({ scope }: { scope: RoleEditPageViewScope }) {
  const {
    currentRole,
    relationshipSummary,
    currentRelationshipState,
    relationshipDelta,
    updateBasePoint,
    formatSigned,
    selectedEventType,
    setSelectedEventType,
    resetEventDelta,
    saving,
    saveDeveloperAffect,
    selectedEventMeta,
    activeEventDimensions,
    selectedEvent,
    updateEventDelta,
    relationshipDebug,
  } = scope;
  const loadedSnapshot = useRoleStore(state => state.loadedSnapshot);
  const eventChanged = JSON.stringify(currentRole?.event_deltas) !== JSON.stringify(loadedSnapshot?.event_deltas);
  const baseChanged = JSON.stringify(currentRole?.base_point) !== JSON.stringify(loadedSnapshot?.base_point);
  const currentPoint = relationshipDebug.snapshot?.values ?? currentRelationshipState;
  const canAdjust = relationshipDebug.available && Boolean(relationshipDebug.snapshot)
    && !baseChanged && !saving && !relationshipDebug.busy && !relationshipDebug.conflict;
  const personalityBusy = saving || relationshipDebug.busy;
  // 调用点位于 RoleEditView 的 currentRole 非空分支内；类型层面保持窄化以匹配原内联语义。
  if (!currentRole) return null;
  return (
    <>
      <div className="mb-6">
          <h4 className="mb-1 text-sm font-semibold">Layer 1 · 基础人格</h4>
          <p className="mb-3 text-xs text-muted-foreground">{currentRole.shared ? "保存在账号中，影响这位角色后续聊天的默认倾向。" : "保存在本机，作为这位角色的初始人格基线。"}</p>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {BASE_DIMENSIONS.map((dimension) => (
              <div key={`dev-base-${dimension.key}`} className="surface-quiet p-3">
                <div className="mb-2 flex items-start justify-between gap-2 text-sm">
                  <div>
                    <p className="font-medium text-foreground">{dimension.label}</p>
                    <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{dimension.hint}</p>
                  </div>
                  <span className="numeric-tabular text-muted-foreground">
                    {currentRole.base_point[dimension.key].toFixed(2)}
                  </span>
                </div>
                <Slider
                  aria-label={`基础人格 · ${dimension.label}`}
                  disabled={personalityBusy}
                  min={dimension.min}
                  max={dimension.max}
                  step={dimension.step}
                  value={[currentRole.base_point[dimension.key]]}
                  onValueChange={(value) => updateBasePoint(dimension.key, value[0] ?? 0)}
                />
              </div>
            ))}
          </div>
          <T2Button className="mt-3" disabled={personalityBusy || !baseChanged} onClick={() => void saveDeveloperAffect("base_point")}>
            <Save className="size-4" />保存基础人格
          </T2Button>
        </div>

        <div className="mb-6">
          <h4 className="mb-1 text-sm font-semibold">Layer 2 · 当前关系层</h4>
          <p className="mb-3 text-xs text-muted-foreground">{relationshipDebug.available
            ? currentRole.shared
              ? "保存在账号中，影响后续对话。手动覆盖的维度会保留，直到再次调整。"
              : "应用后会保存到本机当前世界，影响后续对话。"
            : "时间衰减后的当前关系状态，只读展示。"}</p>
          <div className="surface-muted mb-3 p-3 text-sm leading-7 text-muted-foreground">
            {relationshipSummary || "你们的互动还不算多，TA 现在大多还是按最初的设定在回应你。"}
          </div>
          {currentPoint ? (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {BASE_DIMENSIONS.map((dimension) => (
                <div key={`dev-rel-${dimension.key}`} className="surface-quiet p-3">
                  <div className="mb-2 flex items-start justify-between gap-2 text-sm">
                    <div>
                      <p className="font-medium text-foreground">{dimension.label}</p>
                      <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{dimension.hint}</p>
                    </div>
                    <div className="text-right text-xs">
                      <p className="numeric-tabular text-muted-foreground">当前 {currentPoint[dimension.key].toFixed(2)}</p>
                      {relationshipDebug.draft[dimension.key] !== undefined
                        ? <p className="numeric-tabular">待应用 {relationshipDebug.draft[dimension.key]?.toFixed(2)}</p>
                        : !relationshipDebug.snapshot && relationshipDelta && <p className="numeric-tabular text-muted-foreground">Δ {formatSigned(relationshipDelta[dimension.key])}</p>}
                    </div>
                  </div>
                  <Slider aria-label={`当前关系层 · ${dimension.label}`} min={dimension.min} max={dimension.max} step={dimension.step}
                    value={[relationshipDebug.draft[dimension.key] ?? currentPoint[dimension.key]]} disabled={!canAdjust}
                    onValueChange={values => { if (canAdjust && values[0] !== undefined) relationshipDebug.change(dimension.key, values[0]); }} />
                </div>
              ))}
            </div>
          ) : (
            <div className="surface-quiet px-4 py-6 text-center text-sm text-muted-foreground">
              当前关系状态暂不可用，请稍后重试。
            </div>
          )}
          {relationshipDebug.available && (
            <div className="mt-3 space-y-2">
              {baseChanged && <p className="text-sm text-muted-foreground">请先保存或还原基础人格，再调整当前关系。</p>}
              {relationshipDebug.error && <p role="alert" className="text-sm text-destructive">{relationshipDebug.error}</p>}
              {relationshipDebug.saved && <p role="status" className="text-sm">已应用当前关系调整</p>}
              {relationshipDebug.dirty && <p className="text-xs text-muted-foreground">关闭面板会保留未应用草稿。</p>}
              <div className="flex flex-wrap gap-2">
                <T2Button onClick={() => void relationshipDebug.save()} disabled={!canAdjust || !relationshipDebug.dirty}>应用 Layer 2 调整</T2Button>
                <T2Button variant="outline" onClick={relationshipDebug.discard} disabled={relationshipDebug.busy || !relationshipDebug.dirty}>撤销未应用修改</T2Button>
                <T2Button variant="ghost" onClick={() => void relationshipDebug.reload()} disabled={relationshipDebug.busy || relationshipDebug.dirty}>重新读取</T2Button>
              </div>
            </div>
          )}
        </div>

        <div>
          <h4 className="mb-1 text-sm font-semibold">Layer 3 · 事件增量</h4>
          <p className="mb-3 text-xs text-muted-foreground">{currentRole.shared ? "保存在账号中，只有对话遇到对应事件时才用于回应。" : "保存在本机，用于对应事件的反应。"}</p>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <T2Select
              aria-label="事件类型"
              value={selectedEventType}
              options={EVENT_TYPES.map((eventMeta) => ({ value: eventMeta.key as EventType, label: eventMeta.label }))}
              onValueChange={setSelectedEventType}
              className="w-auto min-w-[180px]"
            />
            <T2Button variant="outline" disabled={personalityBusy} onClick={() => resetEventDelta(selectedEventType)}>
              <RotateCcw className="mr-2 size-4" />归零
            </T2Button>
            <T2Button size="lg" onClick={() => void saveDeveloperAffect("event_deltas")} disabled={personalityBusy || !eventChanged} className="px-6">
              <Save className="mr-2 size-4" />{saving ? "保存中..." : "保存事件增量"}
            </T2Button>
          </div>
          <div className="surface-muted mb-3 p-3">
            <p className="text-sm font-medium">{selectedEventMeta.label}</p>
            <p className="mt-1 text-xs leading-7 text-muted-foreground">{selectedEventMeta.note}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {activeEventDimensions.length > 0 ? (
                activeEventDimensions.map((dimension) => (
                  <span key={`dev-chip-${dimension.key}`}
                    className="border border-[var(--t2-ink)] px-3 py-1 font-[family-name:var(--t2-mono)] text-xs text-[var(--t2-ink)]">
                    {dimension.label} {formatSigned(selectedEvent?.[dimension.key] || 0)}
                  </span>
                ))
              ) : (
                <span className="border border-dashed border-border px-3 py-1 text-xs text-muted-foreground">
                  这一类情况暂时没有额外偏移，TA 会更接近基本设定来回应。
                </span>
              )}
            </div>
          </div>
          {selectedEvent && (
            <div className="grid gap-3 sm:grid-cols-2">
              {DELTA_DIMENSIONS.map((dimension) => (
                <div key={`dev-delta-${dimension.key}`} className="surface-quiet p-3">
                  <div className="mb-2 flex items-start justify-between gap-2 text-xs">
                    <div>
                      <p className="font-medium text-foreground">{dimension.label}</p>
                      <p className="mt-0.5 leading-5 text-muted-foreground">{dimension.hint}</p>
                    </div>
                    <span className="numeric-tabular text-muted-foreground">{formatSigned(selectedEvent[dimension.key])}</span>
                  </div>
                  <Slider aria-label={`事件增量 · ${dimension.label}`} min={dimension.min} max={dimension.max} step={dimension.step}
                    disabled={personalityBusy}
                    value={[selectedEvent[dimension.key]]}
                    onValueChange={(value) => updateEventDelta(selectedEventType, dimension.key, value[0] ?? 0)} />
                </div>
              ))}
            </div>
          )}
        </div>
    </>
  );
}
