import { Copy } from "lucide-react";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import { T2Toast } from "~/components/ui/t2-toast";
import { T2Button } from "~/components/ui/t2-button";
import { useT2Notice } from "~/hooks/useT2Notice";
import { useShowErrorDetails } from "~/lib/error-details-preference";
import type { useWorkshopRestoration } from "../hooks/useWorkshopRestoration";
import { describeWorkshopFailure } from "../taskRecovery";

export function TaskRecoveryNotice({ restoration }: { restoration: ReturnType<typeof useWorkshopRestoration> }) {
  const { notice, showNotice, showError, clearNotice } = useT2Notice();
  const [showErrorDetails] = useShowErrorDetails();
  const describedFailures = restoration.details?.failures?.map((failure, index) => ({
    failure,
    index,
    summary: describeWorkshopFailure(failure),
  })) ?? [];
  const hasUnsettled = describedFailures.some(item => item.summary.unsettled);

  async function copyRequestId(requestId: string) {
    try {
      await navigator.clipboard.writeText(requestId);
      showNotice("已复制请求号");
    } catch {
      showError("复制失败，请手动选中复制");
    }
  }

  return <>
    <T2Toast message={restoration.message} tone="info" durationMs={0} onDismiss={restoration.clearMessage} />
    <T2Toast message={notice?.message || ""} tone={notice?.tone} onDismiss={clearNotice} />
    {restoration.details && <section className="workshop-warning-banner" aria-label="生成任务详情">
      <h2>生成任务详情</h2>
      <ul>
        {describedFailures.map(({ failure, index, summary }) => {
          const { reason, billing, detail } = summary;
          return <li key={`${failure.request_id ?? failure.label}-${index}`}>
            <strong>{failure.label}</strong>
            <p>{reason}{billing}</p>
            {showErrorDetails && detail ? (
              <code className="mt-1 block break-all rounded-[4px] bg-[var(--t2-surface-soft)] px-2 py-1 font-mono text-xs text-[var(--t2-ink)]">
                {detail}
              </code>
            ) : null}
            {failure.receipt?.stage === "result_returned" && failure.receipt.result_available === false
              && <p>服务器当前已无法提供原结果。</p>}
            {failure.request_id && (
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <p className="break-all">请求号 {failure.request_id}</p>
                <T2Button type="button" variant="ghost" size="sm" onClick={() => void copyRequestId(failure.request_id!)}>
                  <Copy className="size-3.5" aria-hidden="true" />复制请求号
                </T2Button>
              </div>
            )}
          </li>;
        })}
      </ul>
      {restoration.canRestoreCandidates && <T2Button type="button" variant="outline" disabled={restoration.restoringCandidates}
        onClick={() => void restoration.restoreCandidates()}>
        {restoration.restoringCandidates ? "正在取回原候选" : "取回原候选"}
      </T2Button>}
      {restoration.candidateMessage && <p role="status">{restoration.candidateMessage}</p>}
      {hasUnsettled
        ? <p>请保留原请求号，等核对费用后再决定是否重新生成。手动补充可继续使用现有草稿。</p>
        : <p>可以继续手动补充。重新生成会发起新的模型请求。</p>}
    </section>}
    {restoration.recoveryReadError && <div className="workshop-warning-banner" role="status">
      <p>{restoration.recoveryReadError}</p>
      <T2Button type="button" variant="outline" onClick={restoration.retryRecovery}>重试恢复任务</T2Button>
    </div>}
    <ThemedDialog open={Boolean(restoration.pendingRecovery)} title="另有未完成的草稿"
      description={`当前草稿与「${restoration.pendingRecovery?.input.name ?? ""}」的任务不同。恢复此任务将替换当前草稿，是否继续？`}
      confirmLabel="恢复此任务" cancelLabel="保留当前草稿" onConfirm={restoration.acceptRecovery}
      onCancel={restoration.keepDraft} onClose={restoration.keepDraft} />
  </>;
}
