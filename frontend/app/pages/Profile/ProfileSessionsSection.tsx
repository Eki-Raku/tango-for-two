import { useRef, useState } from "react";
import { Monitor, RefreshCw, Smartphone } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "~/components/ui/dialog";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import { T2Button } from "~/components/ui/t2-button";
import { T2Pagination } from "~/components/ui/t2-pagination";
import type { AuthSessionSummary } from "~/lib/api";
import { normalizeDisplayDeviceLabel } from "~/lib/device-identity";

function formatSessionTime(value: number, timezone: string) {
  if (!Number.isFinite(value) || value <= 0) return "未知";
  return new Date(value * 1000).toLocaleString("zh-CN", {
    month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: timezone,
  });
}

export type ProfileSessionsSectionProps = {
  open: boolean;
  onClose: () => void;
  sessions: AuthSessionSummary[];
  sessionsLoading: boolean;
  error: string;
  onRefresh: () => Promise<void>;
  busy: boolean;
  displayTimezone: string;
  revokingSessionId: string | null;
  setAllLogoutOpen: (open: boolean) => void;
  handleRevokeSession: (sessionId: string) => Promise<boolean>;
  onRevokeOthers: () => Promise<boolean>;
};

export function ProfileSessionsSection({ open, onClose, sessions, sessionsLoading, error, onRefresh, busy, displayTimezone, revokingSessionId, setAllLogoutOpen, handleRevokeSession, onRevokeOthers }: ProfileSessionsSectionProps) {
  const previousFocus = useRef<HTMLElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [othersConfirm, setOthersConfirm] = useState(false);
  const [page, setPage] = useState(0);
  const [revokeTarget, setRevokeTarget] = useState<AuthSessionSummary | null>(null);
  const current = sessions.find(item => item.current);
  const others = sessions.filter(item => !item.current).sort((a, b) => b.last_seen_at - a.last_seen_at);
  const pageCount = Math.max(1, Math.ceil(others.length / 5));
  const activePage = Math.min(page, pageCount - 1);
  const visible = others.slice(activePage * 5, activePage * 5 + 5);

  function sessionRow(item: AuthSessionSummary) {
    const label = normalizeDisplayDeviceLabel(item.device_label, item.user_agent);
    const DeviceIcon = /iPhone|iPad|Android/i.test(label) ? Smartphone : Monitor;
    return <li key={item.session_id} className={`profile-device-row${item.current ? " is-current" : ""}`}>
      <span className="profile-row-icon"><DeviceIcon aria-hidden="true" /></span>
      <div className="profile-device-copy"><strong>{label}</strong><p>{item.last_ip || "IP 未知"} · {formatSessionTime(item.last_seen_at, displayTimezone)}</p></div>
      {item.current ? <span className="profile-device-current">当前会话</span> : <T2Button variant="ghost" size="sm" onClick={() => setRevokeTarget(item)} disabled={Boolean(revokingSessionId) || busy || sessionsLoading}>退出</T2Button>}
    </li>;
  }

  return <>
    <Dialog open={open} onOpenChange={next => { if (!next && !busy && !revokingSessionId) { setPage(0); onClose(); } }}>
      <DialogContent presentation="themed" className="profile-devices-dialog" onOpenAutoFocus={event => { previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; event.preventDefault(); headingRef.current?.focus(); }}
        onCloseAutoFocus={event => { event.preventDefault(); if (previousFocus.current?.isConnected) previousFocus.current.focus(); }}>
        <header className="profile-devices-header"><DialogTitle ref={headingRef} tabIndex={-1}>登录设备</DialogTitle><DialogDescription className="sr-only">查看和管理登录设备</DialogDescription></header>
        <div className="profile-devices-toolbar"><span>{sessionsLoading ? "正在刷新" : error ? "暂时无法读取" : `${sessions.length} 个登录会话`}</span><T2Button variant="ghost" size="icon" aria-label="刷新登录设备" disabled={sessionsLoading || busy || Boolean(revokingSessionId)} onClick={() => void onRefresh()}><RefreshCw className="size-4" /></T2Button></div>
        <div className="profile-devices-body soft-scrollbar" aria-busy={sessionsLoading}>
          {error ? <p className="profile-device-empty" role="alert">{error}</p> : sessionsLoading && !sessions.length ? <p className="profile-device-empty">正在读取登录设备…</p> : !sessions.length ? <p className="profile-device-empty">暂无可管理的登录会话</p> : <>
            {current ? <ul aria-label="当前设备">{sessionRow(current)}</ul> : null}
            <ul aria-label="其他登录会话">{visible.map(sessionRow)}</ul>
          </>}
        </div>
        <T2Pagination
          ariaLabel="登录设备分页"
          className="profile-devices-pagination"
          page={activePage + 1}
          total={others.length}
          pageSize={5}
          unitLabel="个其他会话"
          prevAriaLabel="上一页设备"
          nextAriaLabel="下一页设备"
          hideOnSinglePage
          onPageChange={nextPage => setPage(nextPage - 1)}
        />
        <footer className="profile-devices-footer"><T2Button variant="outline" onClick={() => setOthersConfirm(true)} disabled={busy || sessionsLoading || Boolean(error) || !others.length}>退出其他设备</T2Button><T2Button variant="ghost" onClick={() => setAllLogoutOpen(true)} disabled={busy || sessionsLoading || Boolean(error)}>退出全部设备</T2Button></footer>
      </DialogContent>
    </Dialog>
    <ThemedDialog open={othersConfirm} title="退出其他设备？" description="当前登录会保留。其他设备的登录会话和免验证码信任将撤销，需要重新验证后登录。" confirmLabel="退出其他设备" busy={busy}
      onClose={() => setOthersConfirm(false)} onConfirm={async () => { if (await onRevokeOthers()) { setOthersConfirm(false); setPage(0); } }} />
    <ThemedDialog open={Boolean(revokeTarget)} title="退出这个登录会话？" description={revokeTarget ? `${normalizeDisplayDeviceLabel(revokeTarget.device_label, revokeTarget.user_agent)} 将退出登录，此设备的免验证码信任也会撤销。` : undefined} confirmLabel="确认退出" busy={Boolean(revokingSessionId)}
      onClose={() => setRevokeTarget(null)} onConfirm={async () => { if (revokeTarget) { if (await handleRevokeSession(revokeTarget.session_id)) setRevokeTarget(null); } }} />
  </>;
}
