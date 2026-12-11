import { T2Label } from "~/components/ui/t2-label";
import { T2ContextPanel } from "~/components/ui/t2-context-panel";
import { Brain, Check, Loader2, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";

import { T2Select } from "~/components/ui/t2-select";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import { T2Button } from "~/components/ui/t2-button";
import { T2Input } from "~/components/ui/t2-input";
import { errorUserMessage } from "~/lib/api-error";
import { selectAuthUser, useAuthStore } from "~/stores/authStore";
import {
  relationshipApi,
  type RelationshipCognitionItem,
  type RelationshipCognitionManagement,
  type RelationshipCognitionSection,
} from "~/lib/api";


const SECTION_LABELS: Record<RelationshipCognitionSection, string> = {
  user_model: "TA 对你的了解",
  shared_history: "你们的共同经历",
  relationship_model: "关系默契与未完事项",
  role_adaptations: "TA 为相处做的调整",
};

const SECTION_ORDER = Object.keys(SECTION_LABELS) as RelationshipCognitionSection[];
const SECTION_OPTIONS = SECTION_ORDER.map((section) => ({ value: section, label: SECTION_LABELS[section] }));

const BELIEF_STATUS_LABELS: Record<string, string> = {
  active: "目前的了解",
  superseded: "已被更正",
  invalidated: "已失效",
  resolved: "已解决",
};

const SOURCE_CATEGORY_LABELS: Record<string, string> = {
  memory: "共同记忆",
  relationship_event: "关系事件",
  user_action: "你的更正",
};

type ActionDialog =
  | {
      kind: "correct";
      section: RelationshipCognitionSection;
      item: RelationshipCognitionItem;
      summary: string;
      initialSection: RelationshipCognitionSection;
      initialSummary: string;
    }
  | {
      kind: "forget";
      section: RelationshipCognitionSection;
      item: RelationshipCognitionItem;
    }
  | {
      kind: "confirm";
      section: RelationshipCognitionSection;
      item: RelationshipCognitionItem;
      summary: string;
      initialSection: RelationshipCognitionSection;
      initialSummary: string;
    };

type RelationshipCognitionPanelProps = {
  roleId: number;
  backendPath?: string;
  enabled: boolean;
  canManage: boolean;
  onNotice: (message: string) => void;
};

export function formatObservedAt(value: number, displayTimezone = "Asia/Shanghai"): string {
  const date = new Date(Number(value) * 1000);
  if (!Number.isFinite(value) || value <= 0 || Number.isNaN(date.getTime())) return "时间未知";
  const options: Intl.DateTimeFormatOptions = {
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  };
  try {
    return new Intl.DateTimeFormat("zh-CN", { ...options, timeZone: displayTimezone || "Asia/Shanghai" }).format(date);
  } catch {
    return new Intl.DateTimeFormat("zh-CN", { ...options, timeZone: "Asia/Shanghai" }).format(date);
  }
}

export function RelationshipCognitionPanel({
  roleId,
  backendPath,
  enabled,
  canManage,
  onNotice,
}: RelationshipCognitionPanelProps) {
  const user = useAuthStore(selectAuthUser);
  const displayTimezone = user?.display_timezone || user?.user_timezone || "Asia/Shanghai";
  const [snapshot, setSnapshot] = useState<RelationshipCognitionManagement | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<ActionDialog | null>(null);
  useEffect(() => { if (!canManage) setDialog(null); }, [canManage]);

  useEffect(() => {
    if (!enabled || roleId <= 0) {
      setSnapshot(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    void relationshipApi.fetchCognition(roleId, backendPath)
      .then((next) => {
        if (!cancelled) setSnapshot(next);
      })
      .catch((cause) => {
        if (!cancelled) {
          setSnapshot(null);
          setError(errorUserMessage(cause, "暂时无法读取彼此的了解，请稍后重试"));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [backendPath, enabled, roleId]);

  const commitDialog = async () => {
    if (!canManage || !dialog || !snapshot || busy) return;
    setBusy(true);
    setError("");
    try {
      let next: RelationshipCognitionManagement;
      if (dialog.kind === "correct") {
        next = await relationshipApi.correctCognition(roleId, {
          section: dialog.section,
          key: dialog.item.key,
          summary: dialog.summary,
          expectedRevision: snapshot.revision,
        }, backendPath);
        onNotice("这项了解已按你的说法更正");
      } else if (dialog.kind === "forget") {
        next = await relationshipApi.forgetCognition(roleId, {
          section: dialog.section,
          key: dialog.item.key,
          expectedRevision: snapshot.revision,
        }, backendPath);
        onNotice("已忘记这项内容");
      } else {
        next = await relationshipApi.confirmCognitionHypothesis(roleId, {
          key: dialog.item.key,
          targetSection: dialog.section,
          summary: dialog.summary,
          expectedRevision: snapshot.revision,
        }, backendPath);
        onNotice("这项猜测已由你确认");
      }
      setSnapshot(next);
      setDialog(null);
    } catch (cause) {
      setError(errorUserMessage(cause, "未能保存修改，请刷新后重试"));
    } finally {
      setBusy(false);
    }
  };

  const undoAction = async (actionId: string) => {
    if (!canManage || !snapshot || busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await relationshipApi.undoCognitionAction(
        roleId,
        actionId,
        snapshot.revision,
        backendPath,
      );
      setSnapshot(next);
      onNotice("已撤销上次修改");
    } catch (cause) {
      setError(errorUserMessage(cause, "撤销失败，请刷新后重试"));
    } finally {
      setBusy(false);
    }
  };

  const dialogTitle = dialog?.kind === "correct"
    ? "更正 TA 的了解"
    : dialog?.kind === "forget"
      ? "忘记这项内容？"
      : "确认这项猜测";
  const dialogDescription = dialog?.kind === "forget"
    ? "忘记后，这项内容不会再用于对话。之后可以在修改记录中撤销。"
    : "TA 今后会以你的更正为准。";

  return (
    <section className="mt-5 border-t border-border/50 pt-5" aria-labelledby="relationship-cognition-title">
      <div className="mb-3 flex items-start gap-3">
        <span className="rounded-[4px] border border-primary/20 bg-primary/10 p-2 text-primary">
          <Brain className="size-4" />
        </span>
        <div>
          <h4 id="relationship-cognition-title" className="text-sm font-semibold text-foreground">
            彼此的了解
          </h4>
          <p className="mt-1 text-xs leading-6 text-muted-foreground">
            记错的内容可以更正，也可以让 TA 忘记。
          </p>
        </div>
      </div>

      {loading ? (
        <div role="status" className="surface-quiet flex items-center justify-center gap-2 px-4 py-6 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          正在读取…
        </div>
      ) : snapshot ? (
        <div className="space-y-3">
          {SECTION_ORDER.map((section) => (
            <div key={section} className="surface-quiet p-3">
              <p className="text-xs font-medium text-foreground">{SECTION_LABELS[section]}</p>
              <div className="mt-2 space-y-2">
                {snapshot.sections[section].length > 0 ? snapshot.sections[section].map((item) => (
                  <div key={item.id} className="flex flex-col gap-2 rounded-[4px] border border-border/50 bg-background/25 p-3 sm:flex-row sm:items-center sm:justify-between">
                    <p className="min-w-0 text-xs leading-6 text-muted-foreground">{item.summary}</p>
                    <div className="flex shrink-0 gap-1.5">
                      <T2Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={!canManage || busy}
                        onClick={() => setDialog({ kind: "correct", section, item, summary: item.summary, initialSection: section, initialSummary: item.summary })}
                      >
                        更正
                      </T2Button>
                      <T2Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="text-destructive"
                        disabled={!canManage || busy}
                        onClick={() => setDialog({ kind: "forget", section, item })}
                      >
                        忘记
                      </T2Button>
                    </div>
                  </div>
                )) : (
                  <p className="text-xs leading-6 text-muted-foreground">暂无已确认内容。</p>
                )}
              </div>
            </div>
          ))}

          <div className="surface-quiet p-3">
            <p className="text-xs font-medium text-foreground">待你确认的猜测</p>
            <p className="mt-1 text-xs leading-6 text-muted-foreground">
              这些只是 TA 的暂时判断，确认前不会当作事实。
            </p>
            <div className="mt-2 space-y-2">
              {snapshot.private_hypotheses.length > 0 ? snapshot.private_hypotheses.map((item) => (
                <div key={item.id} className="flex flex-col gap-2 rounded-[4px] border border-border/50 bg-background/25 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="min-w-0 text-xs leading-6 text-muted-foreground">{item.summary}</p>
                  <T2Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!canManage || busy}
                    onClick={() => setDialog({ kind: "confirm", section: "user_model", item, summary: item.summary, initialSection: "user_model", initialSummary: item.summary })}
                  >
                    <Check className="size-3.5" />
                    确认或修正
                  </T2Button>
                </div>
              )) : (
                <p className="text-xs leading-6 text-muted-foreground">当前没有需要你确认的猜测。</p>
              )}
            </div>
          </div>

          {snapshot.audit.length > 0 ? (
            <div className="surface-quiet p-3">
              <p className="text-xs font-medium text-foreground">最近变更</p>
              <div className="mt-2 space-y-2">
                {snapshot.audit.slice(0, 6).map((item) => (
                  <div key={item.action_id} className="flex items-center justify-between gap-3 text-xs leading-6">
                    <div className="min-w-0">
                      <p className="truncate text-muted-foreground">{item.summary}</p>
                      <p className="text-[11px] text-muted-foreground/70">{formatObservedAt(item.observed_at, displayTimezone)}</p>
                    </div>
                    {item.can_undo ? (
                      <T2Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={!canManage || busy}
                        onClick={() => void undoAction(item.action_id)}
                      >
                        <RotateCcw className="size-3.5" />
                        撤销
                      </T2Button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {(snapshot.belief_history ?? []).length > 0 ? (
            <T2ContextPanel label="了解的变化">

              <div className="mt-2 space-y-2">
                {(snapshot.belief_history ?? []).slice(0, 8).map((item) => (
                  <div key={item.revision_id} className="rounded-[4px] border border-border/50 bg-background/25 p-3">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground/75">
                      <span>{BELIEF_STATUS_LABELS[item.status] ?? "过去的了解"}</span>
                      <span>第 {item.revision_no} 版</span>
                      <span>{formatObservedAt(item.valid_from, displayTimezone)}</span>
                      {item.source_categories.map((source) => (
                        <span key={source}>{SOURCE_CATEGORY_LABELS[source] ?? "关系证据"}</span>
                      ))}
                    </div>
                    <p className="mt-1 text-xs leading-6 text-muted-foreground">{item.summary}</p>
                  </div>
                ))}
              </div>
            </T2ContextPanel>
          ) : null}
        </div>
      ) : (
        <div className="surface-quiet px-4 py-6 text-center text-sm text-muted-foreground">
          暂时无法读取彼此的了解。
        </div>
      )}

      {error ? <p role="alert" className="mt-3 text-xs leading-6 text-destructive">{error}</p> : null}

      <ThemedDialog
        open={canManage && dialog !== null}
        dirty={Boolean(dialog && dialog.kind !== "forget" && (dialog.summary !== dialog.initialSummary || dialog.section !== dialog.initialSection))}
        title={dialogTitle}
        description={dialogDescription}
        confirmLabel={busy ? "保存中" : dialog?.kind === "forget" ? "确认忘记" : "保存"}
        cancelLabel="取消"
        busy={busy}
        onClose={() => {
          if (!busy) setDialog(null);
        }}
        onConfirm={() => void commitDialog()}
      >
        {dialog && dialog.kind !== "forget" ? (
          <div className="space-y-3">
            {dialog.kind === "confirm" ? (
              <div className="block text-xs font-medium text-foreground">
                归入
                <T2Select
                  aria-label="归入"
                  className="mt-2"
                  value={dialog.section}
                  disabled={!canManage || busy}
                  options={SECTION_OPTIONS}
                  onValueChange={(section) => setDialog({ ...dialog, section })}
                />
              </div>
            ) : null}
            <T2Label className="block text-xs font-medium text-foreground">
              你的明确说法
              <T2Input
                className="mt-2"
                value={dialog.summary}
                maxLength={240}
                disabled={!canManage || busy}
                onChange={(event) => setDialog({ ...dialog, summary: event.target.value })}
              />
            </T2Label>
          </div>
        ) : null}
      </ThemedDialog>
    </section>
  );
}
