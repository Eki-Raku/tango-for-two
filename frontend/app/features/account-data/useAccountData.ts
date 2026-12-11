import { useCallback, useEffect, useRef, useState } from "react";

import { errorUserMessage } from "~/lib/api-error";
import {
  accountDataApi,
  downloadAccountExport,
  latestAccountTasks,
  type AccountDataOp,
  type AccountDataPreview,
  type AccountDataTask,
} from "~/lib/api/account-data";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { useAuthStore } from "~/stores";

const POLL_MS = 5_000;

/** 读取本人导出/注销任务；导出整理中时轮询，账号或会话切换后丢弃旧结果。 */
export function useAccountData(backendPath?: string) {
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const updateUser = useAuthStore(state => state.updateUser);
  const [tasks, setTasks] = useState<AccountDataTask[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    if (!sessionId) return;
    const ticket = ++generation.current;
    try {
      const next = await accountDataApi.status(backendPath, { expectedSessionId: sessionId });
      if (ticket !== generation.current) return;
      setTasks(next.tasks);
      setError("");
      if (next.account_status === "active" || next.account_status === "closing") updateUser({ account_status: next.account_status });
    } catch (reason) {
      if (ticket === generation.current) {
        setError(errorUserMessage(reason, "暂时无法读取数据状态"));
      }
    }
  }, [backendPath, sessionId, updateUser]);

  useEffect(() => {
    setTasks(null);
    void refresh();
    return () => { generation.current += 1; };
  }, [refresh]);

  const { exportTask, downloadableExport, closureTask } = latestAccountTasks(tasks ?? []);
  const exportWorking = exportTask?.status === "pending" || exportTask?.status === "running";
  useEffect(() => {
    if (!exportWorking) return;
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [exportWorking, refresh]);

  const requestClosureCode = useCallback(async () => {
    if (!sessionId || busy) return null;
    setBusy(true);
    setError("");
    try {
      return await accountDataApi.preview("delete_account", backendPath, { expectedSessionId: sessionId });
    } catch (reason) {
      setError(errorUserMessage(reason, "验证码暂时无法发送"));
      return null;
    } finally {
      setBusy(false);
    }
  }, [backendPath, busy, sessionId]);

  const start = useCallback(async (op: AccountDataOp, verification?: { preview: AccountDataPreview; code: string }) => {
    if (!sessionId || busy || (op === "delete_account" && !verification)) return null;
    setBusy(true);
    setError("");
    try {
      const preview = verification?.preview ?? await accountDataApi.preview(op, backendPath, { expectedSessionId: sessionId });
      const task = await accountDataApi.confirm(preview.task_id, preview.confirmation_token, backendPath, { expectedSessionId: sessionId }, verification?.code);
      if (op === "delete_account") updateUser({ account_status: "closing" });
      await refresh();
      return task;
    } catch (reason) {
      setError(errorUserMessage(reason, op === "delete_account" ? "注销没有提交，请稍后再试" : "导出没有开始，请稍后再试"));
      return null;
    } finally {
      setBusy(false);
    }
  }, [backendPath, busy, refresh, sessionId, updateUser]);

  const run = useCallback(async (action: () => Promise<unknown>, failure: string) => {
    if (busy) return false;
    setBusy(true);
    setError("");
    try {
      await action();
      await refresh();
      return true;
    } catch (reason) {
      setError(errorUserMessage(reason, failure));
      return false;
    } finally {
      setBusy(false);
    }
  }, [busy, refresh]);

  const scope = sessionId ? { expectedSessionId: sessionId } : undefined;
  return {
    loaded: tasks !== null, error, busy, exportTask, downloadableExport, exportWorking, closureTask, refresh, start, requestClosureCode,
    download: (task: AccountDataTask) => run(() => downloadAccountExport(task.download_url ?? "", backendPath, true, sessionId), "下载没有完成，请稍后重试"),
    retry: (task: AccountDataTask) => run(() => accountDataApi.retry(task, backendPath, scope), "重试没有开始，请稍后再试"),
    cancelClosure: (task: AccountDataTask) => run(async () => {
      await accountDataApi.cancel(task.task_id, backendPath, scope);
      updateUser({ account_status: "active" });
    }, "撤销没有完成，请稍后再试"),
  };
}

/** 真实 UTC 秒按账号显示时区格式化为“10月30日 21:05”。 */
export function formatAccountDataTime(seconds: number | null, timezone?: string) {
  if (!seconds || !Number.isFinite(seconds)) return "";
  return new Date(seconds * 1000).toLocaleString("zh-CN", {
    month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone,
  });
}
