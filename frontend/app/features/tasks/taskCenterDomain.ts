import type {
  TaskCenterItem,
  TaskCenterReport,
  TaskCenterStatus,
} from "~/lib/api/tasks";


export function taskStatusLabel(status: TaskCenterStatus): string {
  return {
    queued: "等待中",
    working: "进行中",
    cancelling: "正在取消",
    succeeded: "已完成",
    failed: "未完成",
    cancelled: "已取消",
  }[status];
}

export function taskActionLabel(task: TaskCenterItem): string {
  if (task.task_type === "export_data" || task.task_type === "delete_account") {
    if (task.download_url) return "下载数据";
    if (task.can_cancel) return "撤销注销";
    if (task.can_retry) return "重试";
    return "前往账号";
  }
  if (task.can_cancel) return "取消任务";
  if (task.can_retry) return task.task_type === "embedding" ? "重试记忆整理" : "重新生成";
  if (task.task_type === "avatar" && task.destination?.startsWith("/settings")) return "查看设置";
  if (task.task_type === "embedding") return "查看记忆";
  if (task.status === "failed" || task.status === "cancelled") return "前往恢复";
  return "查看详情";
}

export function taskRefreshDelay(report: TaskCenterReport | null): number | null {
  return report && report.active_count > 0 ? 5_000 : null;
}

export function formatTaskTime(value: number | null | undefined, displayTimezone = "Asia/Shanghai"): string {
  if (!Number.isFinite(value) || Number(value) <= 0) return "未知时间";
  const options: Intl.DateTimeFormatOptions = {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  };
  try {
    return new Intl.DateTimeFormat("zh-CN", { ...options, timeZone: displayTimezone || "Asia/Shanghai" }).format(new Date(Number(value)));
  } catch {
    return new Intl.DateTimeFormat("zh-CN", { ...options, timeZone: "Asia/Shanghai" }).format(new Date(Number(value)));
  }
}
