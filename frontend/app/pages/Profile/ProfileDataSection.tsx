import { useState } from "react";
import { ChevronRight, Download, FileArchive, Loader2, UserX } from "lucide-react";

import { T2Button } from "~/components/ui/t2-button";
import { T2Checkbox } from "~/components/ui/t2-checkbox";
import { T2Input } from "~/components/ui/t2-input";
import { T2Label } from "~/components/ui/t2-label";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import { formatAccountDataTime, useAccountData } from "~/features/account-data/useAccountData";
import type { AccountDataPreview } from "~/lib/api/account-data";
import { localGameReadsEnabled } from "~/lib/api/transport";

/** 账号页“数据与账号”：导出一份副本，或进入可撤销的注销冷静期。 */
export function ProfileDataSection({ backendPath, displayTimezone, disabled }: {
  backendPath: string; displayTimezone: string; disabled: boolean;
}) {
  const data = useAccountData(backendPath);
  const [exportOpen, setExportOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [closurePreview, setClosurePreview] = useState<AccountDataPreview | null>(null);
  const [verificationCode, setVerificationCode] = useState("");
  function closeDialog() {
    setCloseOpen(false);
    setUnderstood(false);
    setClosurePreview(null);
    setVerificationCode("");
  }
  const task = data.exportTask;
  const downloadable = data.downloadableExport;
  const exportHint = !data.loaded ? (data.error ? "暂时无法读取" : "正在读取")
    : task?.status === "pending" || task?.status === "running" ? "正在整理，完成后可在这里下载"
    : (task?.status === "ready" || task?.status === "downloaded") && task.download_url
      ? `已备好，保留到 ${formatAccountDataTime(task.expires_at, displayTimezone)}`
    : task?.status === "failed" ? "上次整理没有完成，可重新发起"
    : "聊天、记忆、日记、角色资料和你上传的图片";
  return <section className="profile-group" aria-labelledby="account-data-title">
    <header className="profile-group-heading"><FileArchive className="size-5" aria-hidden="true" /><h2 id="account-data-title">数据与账号</h2></header>
    <div className="profile-row-surface">
      <T2Button variant="ghost" className="profile-account-row" disabled={disabled || !data.loaded || data.busy || data.exportWorking} aria-haspopup="dialog" onClick={() => setExportOpen(true)}>
        <span className="profile-row-icon">{data.busy ? <Loader2 className="animate-spin" /> : <Download />}</span>
        <span className="profile-row-copy"><span>导出我的数据</span><small>{exportHint}</small></span>
        <span className="profile-row-action">{data.exportWorking ? <Loader2 className="animate-spin" aria-hidden="true" /> : <>新建导出<ChevronRight /></>}</span>
      </T2Button>
      {downloadable ? <T2Button variant="ghost" className="profile-account-row" disabled={disabled || data.busy}
        onClick={() => void data.download(downloadable)}>
        <span className="profile-row-icon"><Download /></span>
        <span className="profile-row-copy">下载已导出的数据</span>
        <span className="profile-row-action">下载<ChevronRight /></span>
      </T2Button> : null}
      {task?.status === "failed" && task.can_retry ? <T2Button variant="outline" disabled={disabled || data.busy}
        onClick={() => void data.retry(task)}>重试导出</T2Button> : null}
      {!localGameReadsEnabled() ? <T2Button variant="ghost" className="profile-account-row" disabled={disabled || !data.loaded || data.busy}
        aria-haspopup="dialog" onClick={() => { setUnderstood(false); setCloseOpen(true); }}>
        <span className="profile-row-icon"><UserX /></span>
        <span className="profile-row-copy"><span>注销账号</span><small>先有 7 天冷静期，期间随时可以撤销</small></span>
        <span className="profile-row-action">注销<ChevronRight /></span>
      </T2Button> : null}
    </div>
    {data.error ? <p className="mt-2 px-1 text-xs text-destructive" role="alert">{data.error}</p> : null}
    {!data.loaded && data.error ? <T2Button variant="outline" onClick={() => void data.refresh()}>重新读取数据状态</T2Button> : null}

    <ThemedDialog open={exportOpen} title="导出我的数据？" busy={data.busy} confirmLabel={data.busy ? "提交中" : "开始整理"}
      description="我们会把你的聊天、记忆、日记、角色资料和上传的图片打包成一个文件。整理需要一点时间，备好后保留 7 天。"
      onClose={() => setExportOpen(false)} onConfirm={async () => { if (await data.start("export_data")) setExportOpen(false); }} />

    <ThemedDialog open={closeOpen} title="注销账号？" busy={data.busy} destructiveConfirm
      confirmDisabled={!understood || !closurePreview || !/^\d{6}$/.test(verificationCode)}
      confirmLabel="确认注销" cancelLabel="再想想" onClose={closeDialog} onConfirm={async () => {
        if (closurePreview && await data.start("delete_account", { preview: closurePreview, code: verificationCode })) closeDialog();
      }}>
      <div className="space-y-3 text-sm leading-6 text-muted-foreground">
        <p>确认后进入 7 天冷静期。这段时间里你仍可以登录、导出数据，或撤销注销；聊天、角色和其他功能会暂停。</p>
        <p>冷静期结束后，你的角色、聊天、记忆、日记和上传的图片会被永久删除，无法找回。建议先导出一份数据。</p>
        <label className="flex items-center gap-3 pt-1 text-foreground">
          <T2Checkbox checked={understood} onCheckedChange={setUnderstood} aria-label="我已了解注销后果" />
          我已了解，冷静期结束后无法恢复
        </label>
        <T2Button type="button" variant="outline" disabled={data.busy || !understood}
          onClick={async () => {
            const preview = await data.requestClosureCode();
            if (preview?.identity_verification) { setClosurePreview(preview); setVerificationCode(""); }
          }}>{closurePreview ? "重新发送验证码" : "发送身份验证码"}</T2Button>
        {closurePreview?.identity_verification ? <div className="space-y-2">
          <p role="status">验证码已发送至 {closurePreview.identity_verification.target_masked}。</p>
          <T2Label htmlFor="account-closure-verification">身份验证码</T2Label>
          <T2Input id="account-closure-verification" inputMode="numeric" autoComplete="one-time-code"
            maxLength={6} value={verificationCode} disabled={data.busy}
            onChange={event => setVerificationCode(event.target.value.replace(/[^0-9]/g, ""))} />
        </div> : null}
        {data.error ? <p className="text-xs text-destructive" role="alert">{data.error}</p> : null}
      </div>
    </ThemedDialog>
  </section>;
}
