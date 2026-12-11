import { useEffect, useState } from "react";

import { T2Button } from "~/components/ui/t2-button";
import type { T2NoticeTone } from "~/hooks/useT2Notice";
import { enableWebPush, getWebPushPermission, type WebPushPermission } from "~/lib/webPush";

const COPY: Record<Exclude<WebPushPermission, "unsupported">, string> = {
  granted: "已允许浏览器通知",
  denied: "浏览器通知已被拒绝，请在浏览器的网站设置里允许通知。",
  prompt: "允许浏览器通知后，关掉页面也能收到新消息提醒。",
};

/** 网页版的通知授权入口；浏览器不支持推送时不显示。 */
export function WebPushPermissionRow({ backendPath, onNotice }: {
  backendPath?: string;
  onNotice: (message: string, tone?: T2NoticeTone) => void;
}) {
  const [permission, setPermission] = useState<WebPushPermission>("unsupported");
  const [busy, setBusy] = useState(false);
  useEffect(() => { setPermission(getWebPushPermission()); }, []);
  if (permission === "unsupported") return null;

  return <div className="surface-quiet mt-3 flex items-center justify-between gap-3 p-3">
    <p role={permission === "denied" ? "alert" : undefined}
      className={permission === "denied" ? "text-xs leading-6 text-destructive" : "text-xs leading-6 text-muted-foreground"}>
      {COPY[permission]}
    </p>
    {permission === "prompt" || permission === "granted" ? <T2Button type="button" variant="secondary" size="sm" disabled={busy}
      onClick={() => {
        setBusy(true);
        void enableWebPush(backendPath).then((result) => {
          setPermission(result);
          if (result === "granted") onNotice("通知已连接");
        })
          .catch(() => {
            setPermission(getWebPushPermission());
            onNotice("通知连接未完成，请重试", "error");
          })
          .finally(() => setBusy(false));
      }}>{permission === "granted" ? "重新连接" : "允许浏览器通知"}</T2Button> : null}
  </div>;
}
