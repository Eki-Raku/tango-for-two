import { optionalCapabilityPaths, useCapabilitySetting, type CapabilitySettingProps } from "./useCapabilitySetting";
import { SceneReady } from "~/components/transition/SceneCut";
import { T2Toast } from "~/components/ui/t2-toast";
import { T2ContextPanel } from "~/components/ui/t2-context-panel";
import { businessDate } from "~/lib/business-clock";
import { T2StatusCard } from "~/components/ui/t2-status-card";
import { T2Button } from "~/components/ui/t2-button";
import { T2Checkbox } from "~/components/ui/t2-checkbox";

type RecentOutcome = { kind: "budget_denied" | "technical_failure" | "held_silence" | "fired" | "cancelled"; reason: string; message: string; at: number };
type Status = { enabled: boolean; lineage_id: string; revision?: string | number; effective: boolean; reason: string | null; recent_outcome?: RecentOutcome | null; frequency: string; affect?: { valence: number; arousal: number; control: number } | null; contact_limits?: { account_limit: number; role_limit: number; delivered: number; occupied: number; remaining: number }; role_limits?: { role_limit: number; delivered: number; remaining: number } };
const reasons: Record<string, string> = {
  sharing_disabled: "分享近况已关闭", proactive_disabled: "账号已暂停主动联系",
  role_proactive_disabled: "尚未允许当前角色主动联系你", no_new_experience: "还没有新的近况可分享",
  quiet_hours: "当前处于免打扰时段", budget_exhausted: "平台 Credits 暂不足以发送近况",
  no_history: "先开始一次对话",
  schedule_not_free: "TA 正在忙自己的事", humanized_active: "正在回复你的消息",
  proactive_active: "已有分享正在处理", account_attention_daily_limit: "所有角色今日联系次数已用完",
  daily_event_limit: "已达到今日联系上限",
  sharing_context_unchanged: "这条近况已判断，等新对话或情境变化后再考虑",
  feedback_reduce_today: "今天减少打扰",
};

function formatOutcomeTime(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const now = businessDate();
  const isToday = d.toDateString() === now.toDateString();
  const timeStr = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  return isToday ? timeStr : `${d.getMonth() + 1}月${d.getDate()}日 ${timeStr}`;
}

export function SharingCapabilityPanel(props: CapabilitySettingProps<Status>) {
  const { workspace = false } = props;
  const { state, reading, busy, error, reload, switchProps, toast } = useCapabilitySetting(
    optionalCapabilityPaths.sharing, "分享设置读取超时，请重新读取", props,
  );
  return <section className="space-y-4" aria-label="能力设置">
    <SceneReady state={state ? "ready" : error ? "error" : "pending"} />
    <div className="space-y-3">
      <div className="capability-toggle"><div><strong>功能开关</strong></div>
        <T2Checkbox variant="switch" aria-label="分享近况" {...switchProps} />
      </div>
      <T2StatusCard>{error && state ? "上次读取的状态 · 当前状态待确认" : state ? !state.enabled ? "已关闭" : `已开启 · ${state.effective ? "等待合适时机分享" : reasons[state.reason || ""] || "暂时无法分享，请刷新重试"}` : error ? "暂时无法读取分享设置" : "正在读取分享设置…"}</T2StatusCard>
      {state?.recent_outcome && <T2ContextPanel label={`最近一次尝试 · ${formatOutcomeTime(state.recent_outcome.at)}`}>
        <p>{state.recent_outcome.message}</p>
      </T2ContextPanel>}
      <p className="min-h-5 text-xs leading-5 text-muted-foreground">{state ? <>联系节奏：{{ standard: "自然", balanced: "适中", low: "少一些" }[state.frequency] || state.frequency}{state.contact_limits ? ` · 所有角色今日剩余 ${state.contact_limits.remaining} 次` : state.role_limits ? ` · 当前角色今日剩余 ${state.role_limits.remaining} 次` : ""}{reading || error ? " · 待更新" : ""}</> : "正在读取联系节奏…"}</p>
      <div className="capability-panel-actions"><T2ContextPanel label="分享条件"><dl className="space-y-4"><div><dt className="font-medium">何时联系</dt><dd className="text-muted-foreground">需要允许主动联系，并遵守联系频率、免打扰时段和账号Credits额度。每次分享仍需有合适的近况和足够额度。</dd></div>{state?.contact_limits ? <div><dt className="font-medium">今日联系次数</dt><dd className="text-muted-foreground">所有角色已发送 {state.contact_limits.delivered} 次，处理中 {state.contact_limits.occupied} 次；合计每天最多 {state.contact_limits.account_limit} 次。当前角色每天最多 {state.contact_limits.role_limit} 次。</dd></div> : state?.role_limits ? <div><dt className="font-medium">今日联系次数</dt><dd className="text-muted-foreground">当前角色今日已发送 {state.role_limits.delivered} 次，每天最多 {state.role_limits.role_limit} 次。</dd></div> : null}<div><dt className="font-medium">已经判断的近况</dt><dd className="text-muted-foreground">有新近况、新对话或活动变化时，TA 会重新考虑是否分享。</dd></div><div><dt className="font-medium">关闭与重新开启</dt><dd className="text-muted-foreground">关闭后保留经历；重新开启不会补发此前的近况。</dd></div></dl></T2ContextPanel>
      {!workspace && <T2Button type="button" variant="secondary" disabled={busy || reading} aria-busy={reading} onClick={reload}>刷新能力状态</T2Button>}</div>
    </div>
    <T2Toast {...toast} tone="error" durationMs={0} />
  </section>;
}
