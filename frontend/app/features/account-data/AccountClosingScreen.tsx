import { useState } from "react";
import { useNavigate } from "react-router";

import { T2Button } from "~/components/ui/t2-button";
import { formatAccountDataTime, useAccountData } from "~/features/account-data/useAccountData";
import { errorUserMessage } from "~/lib/api-error";
import { getRuntimeConfig } from "~/lib/runtime-config";
import { profileDisplayTimezone } from "~/pages/Profile/profileDomain";
import { selectAuthUser, useAuthStore } from "~/stores";

/** 注销冷静期：业务接口均已关闭，保留撤销、发起及下载导出和退出登录。 */
export function AccountClosingScreen() {
  const backendPath = getRuntimeConfig().backendPath;
  const user = useAuthStore(selectAuthUser);
  const logout = useAuthStore(state => state.logout);
  const navigate = useNavigate();
  const data = useAccountData(backendPath);
  const [logoutError, setLogoutError] = useState("");
  const timezone = profileDisplayTimezone(user);
  const closure = data.closureTask;
  const downloadable = data.downloadableExport;
  const deadline = formatAccountDataTime(closure?.scheduled_for ?? null, timezone);

  async function leave() {
    try {
      await logout("current");
      navigate("/login", { replace: true });
    } catch (reason) {
      setLogoutError(errorUserMessage(reason, "退出失败"));
    }
  }

  return <main className="relative flex min-h-[100dvh] flex-col items-center justify-center gap-6 bg-[image:var(--hero-mesh-bg)] px-6 py-6 text-center">
    <div className="max-w-sm space-y-3">
      <h1 className="text-xl font-semibold">账号正在注销</h1>
      <p className="text-sm leading-6 text-muted-foreground">
        {!data.loaded ? "正在读取注销进度…"
          : deadline ? `冷静期到 ${deadline} 结束，之后你的角色、聊天、记忆和日记会被永久删除。在此之前可以随时撤销。`
          : "冷静期内可以随时撤销注销，撤销后一切照旧。"}
      </p>
    </div>
    <div className="flex w-full max-w-xs flex-col gap-3">
      {closure?.can_cancel ? <T2Button disabled={data.busy} onClick={() => void data.cancelClosure(closure)}>
        {data.busy ? "处理中" : "撤销注销"}
      </T2Button> : null}
      {downloadable ? <T2Button variant="secondary" disabled={data.busy} onClick={() => void data.download(downloadable)}>
        下载已导出的数据
      </T2Button> : null}
      {data.exportWorking
        ? <p className="text-xs text-muted-foreground">导出正在整理，完成后会出现下载按钮</p> : null}
      {closure?.can_cancel && !data.exportWorking ? <T2Button variant="secondary" disabled={data.busy}
        onClick={() => void data.start("export_data")}>新建导出</T2Button> : null}
      <T2Button variant="ghost" disabled={data.busy} onClick={() => void leave()}>退出登录</T2Button>
    </div>
    {data.error || logoutError ? <p className="text-xs text-destructive" role="alert">{data.error || logoutError}</p> : null}
  </main>;
}
