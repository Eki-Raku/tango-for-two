import { useEffect, useState } from "react";

import { T2Button } from "~/components/ui/t2-button";
import type { T2NoticeTone } from "~/hooks/useT2Notice";
import {
  NATIVE_RESUME_EVENT,
  openAndroidBackgroundRunSettings,
  readAndroidBackgroundRunStatus,
  type AndroidBackgroundRunStatus,
} from "~/lib/androidBackgroundRun";

/** 显示系统电池优化豁免，返回应用后刷新；厂商省电策略需由用户另行确认。 */
export function AndroidBackgroundRunRow({ onNotice }: {
  onNotice: (message: string, tone?: T2NoticeTone) => void;
}) {
  const [status, setStatus] = useState<AndroidBackgroundRunStatus | null>(null);
  useEffect(() => {
    let request = 0;
    const refresh = () => {
      if (document.hidden) return;
      const current = ++request;
      void readAndroidBackgroundRunStatus().then(next => {
        if (current === request) setStatus(next);
      });
    };
    refresh();
    window.addEventListener(NATIVE_RESUME_EVENT, refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      request++;
      window.removeEventListener(NATIVE_RESUME_EVENT, refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  if (!status) return null;

  return <div className="notification-status-row mt-2 border-t border-[var(--t2-line)] pt-2">
    <div className="notification-status-meta">
      <span className="notification-dot" data-state={status.unrestricted ? "on" : "warn"} aria-hidden="true" />
      <div>
        <strong>后台运行白名单</strong>
        <span>{status.unrestricted ? "已放行省电限制" : status.vendor === "xiaomi" ? "建议设为无限制并启用自启动" : "可能受系统省电限制"}</span>
      </div>
    </div>
    <T2Button type="button" variant="ghost" size="sm" className="shrink-0" onClick={() => {
      void openAndroidBackgroundRunSettings().then(opened => {
        if (!opened) onNotice("无法打开系统设置，请在应用信息中调整省电策略", "error");
      });
    }}>
      去设置
    </T2Button>
  </div>;
}
