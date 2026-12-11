import { useEffect, useState } from "react";
import { useAccess } from "~/features/access/AccessProvider";
import { T2Button } from "~/components/ui/t2-button";
import { CreditsMeter } from "~/components/usage/CreditsMeter";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";
import { characterApi, type CompanionLifeSnapshot } from "~/lib/api/character";
import { readWithinDeadline } from "~/lib/read-within-deadline";
import { errorUserMessage } from "~/lib/api-error";
import { ChatLifeActivitySummary } from "~/pages/Chat/ChatLifeActivitySummary";
import "~/pages/Chat/ChatLifeActivitySummary.css";
import type { CapabilityUsageData } from "./CapabilityUsage";

/** Reuse the same read-only life snapshot as chat; no activity generation is triggered. */
export function CapabilityLifeOverview({ roleId, backendPath, revision, data, usageError, reading, onOpenSchedule, onOpenAccountUsage }: { roleId: number; backendPath?: string; revision: number; data: CapabilityUsageData | null; usageError?: string; reading: boolean; onOpenSchedule?: () => void; onOpenAccountUsage?: () => void }) {
  const access = useAccess();
  const captureOwner = useUiRequestOwner(roleId, backendPath);
  const [snapshot, setSnapshot] = useState<CompanionLifeSnapshot | null>(null);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    const isCurrent = captureOwner();
    const ticket = { controller: new AbortController(), timedOut: false };
    setPending(true); setError("");
    void readWithinDeadline(ticket, () => characterApi.lifeSnapshot(roleId, backendPath, { signal: ticket.controller.signal }))
      .then(value => { if (!ticket.controller.signal.aborted && isCurrent() && value.role_id === roleId) setSnapshot(value); })
      .catch(reason => { if ((!ticket.controller.signal.aborted || ticket.timedOut) && isCurrent()) setError(errorUserMessage(reason)); })
      .finally(() => { if (isCurrent()) setPending(false); });
    return () => ticket.controller.abort();
  }, [roleId, backendPath, revision, captureOwner]);
  const life = data ? data.nodes.find(node => node.id === "life")?.usage ?? { calls: 0, credits: "0", pending_reconcile_calls: 0, measured_tokens: 0, unknown_calls: 0, byok_calls: 0, byok_tokens: 0 } : undefined;
  const historical = pending || !!error;
  return <div className="capability-life-overview"><section aria-label="最近的生活"><h3>最近的生活</h3>
    {snapshot ? <><p className="capability-life-current">{snapshot.current_activity || "暂无可确认的安排"}</p><p className="role-credit-note" role={historical ? "status" : undefined}>{historical ? "当前状态待确认 · 显示上次近况" : "当前安排"} · 读取于 {snapshot.role_local_time.slice(5, 16).replace("T", " ")}</p>
      {snapshot.life_activity ? <ChatLifeActivitySummary activity={snapshot.life_activity} isCurrent={!historical} /> : snapshot.latest_episode_summary ? <p className="capability-life-summary">{snapshot.latest_episode_summary}</p> : <p className="role-credit-note">暂无已提交的生活结果。</p>}</>
      : <p role="status" className="role-credit-note">{pending ? "正在读取近况…" : error || "暂无可确认的生活记录。"}</p>}
    {access.canVisit("/schedule") && onOpenSchedule && <T2Button variant="ghost" size="sm" onClick={onOpenSchedule}>查看近况与日程 →</T2Button>}
    </section><div>{onOpenAccountUsage
      ? <T2Button variant="ghost" size="sm" onClick={onOpenAccountUsage}>查看账号用量 →</T2Button>
      : <CreditsMeter title="生活" cycle={data?.cycle} usage={life} loading={reading} error={usageError}>{data?.interest_usage && <p>持续兴趣已包含在生活消费中，不重复计入角色合计。</p>}</CreditsMeter>}</div></div>;
}
