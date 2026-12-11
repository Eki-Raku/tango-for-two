import { optionalCapabilityPaths, useCapabilitySetting, type CapabilitySettingProps } from "./useCapabilitySetting";
import type { CreditCycle, UsageTotals } from "~/features/settings/PersonalUsageOverview";
import { SceneReady } from "~/components/transition/SceneCut";
import { T2Toast } from "~/components/ui/t2-toast";
import { T2ContextPanel } from "~/components/ui/t2-context-panel";
import { T2StatusCard } from "~/components/ui/t2-status-card";
import { T2Button } from "~/components/ui/t2-button";
import { T2Checkbox } from "~/components/ui/t2-checkbox";

type Status = { enabled: boolean; shared?: boolean; lineage_id: string; revision?: string | number; cycle?: CreditCycle;
  last_outcome: { state: string; at: number } | null;
  usage?: UsageTotals };
const outcomes: Record<string, string> = {
  ready: "回顾已整理",
  no_material: "暂无足够相关旧事",
  budget_paused: "额度不足",
  model_failed: "本次回顾未完成",
};

export function DeepRecallPanel(props: CapabilitySettingProps<Status>) {
  const { workspace = false } = props;
  const { state, reading, busy, error, reload, switchProps, toast } = useCapabilitySetting(
    optionalCapabilityPaths.recall, "回顾设置读取超时，请重新读取", props,
  );
  const outcome = state?.last_outcome;
  return <section className="space-y-3" aria-label="回顾往事">
    <SceneReady state={state ? "ready" : error ? "error" : "pending"} />
    <div className="capability-toggle"><div><strong>功能开关</strong><p>聊起或比较旧事时，结合相关记录回应。</p></div>
      <T2Checkbox variant="switch" aria-label="回顾往事" {...switchProps} />
    </div>
    {(reading || error || !state) && <T2StatusCard>{state ? (reading ? "正在更新 · 暂显示旧值" : "更新失败 · 暂显示旧值") : (error ? "暂时无法读取回顾设置" : "正在读取回顾设置…")}</T2StatusCard>}
    <div className="flex min-h-9 items-center"><T2ContextPanel label={outcome ? outcomes[outcome.state] || "尚未回顾" : "尚未回顾"} title="最近一次回顾">
      {outcome ? <><p>{outcomes[outcome.state] || "本次回顾未完成"}</p><p className="text-muted-foreground">{new Date(outcome.at * 1000).toLocaleString("zh-CN")}</p></> : <p>还没有回顾结果。聊起具体旧事时，会尝试整理相关记录。</p>}
    </T2ContextPanel></div>
    <div className="capability-panel-actions"><T2ContextPanel label="何时回顾"><dl className="space-y-4"><div><dt className="font-medium">触发时机</dt><dd className="text-muted-foreground">聊起具体旧事或比较经历时，尝试整理相关记录。</dd></div><div><dt className="font-medium">基本记忆保留</dt><dd className="text-muted-foreground">关闭增强不会删除已有记忆，也不会关闭基本记忆与纠正。</dd></div></dl></T2ContextPanel>
    {!workspace && <T2Button type="button" variant="secondary" disabled={busy || reading} aria-busy={reading} onClick={reload}>刷新回顾状态</T2Button>}</div>
    <T2Toast {...toast} tone="error" durationMs={0} />
  </section>;
}
