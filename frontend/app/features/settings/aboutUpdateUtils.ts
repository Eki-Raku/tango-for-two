export type InstalledInfo = {
  version: string;
  platform?: string;
  configured: boolean;
  restart_pending: boolean;
  updating: boolean;
};

export type ReleaseInfo = {
  version: string;
  notes: string;
  bytes: number;
};

export type UpdateProgress = {
  received: number;
  total: number;
};

export type InstallAction = "restart" | "permission" | "installer";

export function formatPlatformLabel(platform?: string, native = true): string {
  const key = platform?.trim() || "";
  switch (key) {
    case "windows-x86_64":
      return "Windows · x64";
    case "windows-aarch64":
      return "Windows · ARM64";
    case "darwin-aarch64":
      return "macOS · Apple Silicon";
    case "darwin-x86_64":
      return "macOS · Intel";
    case "android-aarch64":
      return "Android · arm64";
    case "android-x86_64":
      return "Android · x86_64";
    case "android-armv7":
    case "android-arm":
      return "Android · armv7";
    default:
      if (key) return key;
      return native ? "桌面 / 移动客户端" : "Web 客户端";
  }
}

export function formatDecimalMegabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const mb = bytes / 1_000_000;
  return `${mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)} MB`;
}

export function formatDownloadProgress(
  progress?: UpdateProgress,
  fallbackTotal?: number,
): { determinate: boolean; percent: number; verifying: boolean; detail: string } {
  const received = progress && Number.isFinite(progress.received) && progress.received >= 0 ? progress.received : 0;
  const rawTotal = progress && Number.isFinite(progress.total) && progress.total > 0
    ? progress.total
    : (fallbackTotal && Number.isFinite(fallbackTotal) && fallbackTotal > 0 ? fallbackTotal : 0);
  if (rawTotal <= 0) {
    const receivedLabel = formatDecimalMegabytes(received);
    return {
      determinate: false,
      percent: 0,
      verifying: false,
      detail: receivedLabel ? `已下载 ${receivedLabel}` : "正在准备下载…",
    };
  }
  const clampedReceived = Math.min(received, rawTotal);
  const percent = Math.max(0, Math.min(100, Math.floor((clampedReceived * 100) / rawTotal)));
  const receivedLabel = formatDecimalMegabytes(clampedReceived) || "0.0 MB";
  const totalLabel = formatDecimalMegabytes(rawTotal);
  return {
    determinate: true,
    percent,
    verifying: percent === 100,
    detail: `${receivedLabel} / ${totalLabel} · ${percent}%`,
  };
}

export function shortCommit(value?: string): string {
  if (!value) return "—";
  const trimmed = value.trim();
  if (/^[0-9a-f]{40}$/i.test(trimmed)) return trimmed.slice(0, 8);
  return trimmed || "—";
}

export function formatDiagnosticsClipboard(params: {
  native: boolean;
  installed?: InstalledInfo;
  platformLabel: string;
  frontendCommit?: string;
  frontendError?: string;
  backendCommit?: string;
  backendError?: string;
  readAt?: string;
}): string {
  const lines = [
    `运行环境: ${params.platformLabel}`,
    `客户端版本: ${params.native ? (params.installed?.version || "未读取") : "Web"}`,
    `前端提交: ${params.frontendError || params.frontendCommit || "—"}`,
    `后端提交: ${params.backendError || params.backendCommit || "—"}`,
    `UTC: ${params.readAt || "—"}`,
  ];
  return lines.join("\n");
}

let inflightUpdateCheck: Promise<ReleaseInfo | null> | null = null;

/** 共用单飞更新检查，防止静默与手动触发并发覆盖原生端选择态。 */
export function runSingleFlightUpdateCheck(
  checker: () => Promise<ReleaseInfo | null>,
): Promise<ReleaseInfo | null> {
  if (inflightUpdateCheck) return inflightUpdateCheck;
  const run = Promise.resolve().then(checker).finally(() => {
    if (inflightUpdateCheck === run) inflightUpdateCheck = null;
  });
  inflightUpdateCheck = run;
  return run;
}
