import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronRight, Copy, Download, ExternalLink, RefreshCw, RotateCw, ShieldAlert } from "lucide-react";
import T2Mark from "~/components/branding/T2Mark";
import { SceneReady } from "~/components/transition/SceneCut";
import { T2Button } from "~/components/ui/t2-button";
import type { T2NoticeTone } from "~/hooks/useT2Notice";
import {
  formatDecimalMegabytes,
  formatDiagnosticsClipboard,
  formatDownloadProgress,
  formatPlatformLabel,
  runSingleFlightUpdateCheck,
  shortCommit,
  type InstallAction,
  type InstalledInfo,
  type ReleaseInfo,
  type UpdateProgress,
} from "./aboutUpdateUtils";
import { readCommit } from "./systemTools";
import { useSettingsVisible } from "./useSettingsApi";

type Props = { backendPath: string; onNotice: (message: string, tone?: T2NoticeTone) => void };
type VersionPart = { commit?: string; error?: string };

function errorText(reason: unknown, fallback: string) {
  return typeof reason === "string" ? reason : reason instanceof Error ? reason.message : fallback;
}

function Diagnostics({
  backendPath,
  onNotice,
  native,
  installed,
  platformLabel,
}: Props & { native: boolean; installed?: InstalledInfo; platformLabel: string }) {
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<{ frontend: VersionPart; backend: VersionPart; at: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const current = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    const read = async (url: string, component: string): Promise<VersionPart> => {
      const response = await fetch(url, {
        credentials: "omit", cache: "no-store", redirect: "error",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      });
      if (!response.ok) throw new Error(`读取失败（${response.status}）`);
      return { commit: readCommit(await response.json(), component) };
    };
    const results = await Promise.allSettled([
      read("/t2-build-version.json", "frontend"),
      backendPath ? read(`${backendPath.replace(/\/$/, "")}/api/runtime-version`, "backend") : Promise.reject(new Error("未配置服务地址")),
    ]);
    if (controller.signal.aborted) return;
    const toPart = (res: PromiseSettledResult<VersionPart>): VersionPart =>
      res.status === "fulfilled" ? res.value : { error: errorText(res.reason, "读取失败") };
    setReport({ frontend: toPart(results[0]), backend: toPart(results[1]), at: new Date().toISOString() });
    setBusy(false);
  }, [backendPath]);

  useEffect(() => () => current.current?.abort(), []);

  function handleToggle(event: React.SyntheticEvent<HTMLDetailsElement>) {
    const nextOpen = event.currentTarget.open;
    setOpen(nextOpen);
    if (nextOpen && !report && !busy) void refresh();
  }

  async function handleCopy() {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(formatDiagnosticsClipboard({
        native,
        installed,
        platformLabel,
        frontendCommit: report.frontend.commit,
        frontendError: report.frontend.error,
        backendCommit: report.backend.commit,
        backendError: report.backend.error,
        readAt: report.at,
      }));
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
      onNotice("已复制完整诊断信息");
    } catch {
      onNotice("复制失败", "error");
    }
  }

  return (
    <details className="about-diagnostics" open={open} onToggle={handleToggle}>
      <summary className="about-diagnostics-summary">
        <span className="about-diagnostics-title">
          <ChevronRight aria-hidden="true" className="about-diagnostics-chevron" />
          <span>环境诊断</span>
        </span>
        <span className="about-diagnostics-hint">
          {open ? "收起技术信息" : "前后端版本信息"}
        </span>
      </summary>
      <div className="about-diagnostics-body">
        <dl className="about-diagnostics-list">
          <div>
            <dt>客户端</dt>
            <dd>
              <code>{native ? `${installed?.version || "—"} (${platformLabel})` : platformLabel}</code>
            </dd>
          </div>
          <div>
            <dt>前端构建</dt>
            <dd title={report?.frontend.error || report?.frontend.commit}>
              <code>{report?.frontend.error || shortCommit(report?.frontend.commit)}</code>
            </dd>
          </div>
          <div>
            <dt>服务端</dt>
            <dd title={report?.backend.error || report?.backend.commit}>
              <code>{report?.backend.error || shortCommit(report?.backend.commit)}</code>
            </dd>
          </div>
          <div>
            <dt>读取时间</dt>
            <dd>{report ? new Date(report.at).toLocaleString("zh-CN", { hourCycle: "h23" }) : "—"}</dd>
          </div>
        </dl>
        <div className="about-diagnostics-actions">
          <T2Button variant="outline" size="sm" disabled={!report || busy} onClick={() => void handleCopy()}>
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            {copied ? "已复制" : "复制诊断信息"}
          </T2Button>
          <T2Button variant="ghost" size="sm" disabled={busy} onClick={() => void refresh()}>
            <RefreshCw aria-hidden="true" className={busy ? "animate-spin" : ""} />
            重新读取
          </T2Button>
        </div>
      </div>
    </details>
  );
}

export function AboutSettingsSection({ backendPath, onNotice }: Props) {
  const native = isTauri();
  const visible = useSettingsVisible();
  const [installed, setInstalled] = useState<InstalledInfo>();
  const [release, setRelease] = useState<ReleaseInfo | null>(null);
  const [checkedClean, setCheckedClean] = useState(false);
  const [checking, setChecking] = useState(false);
  const [silentCheckFailed, setSilentCheckFailed] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress>();
  const [action, setAction] = useState<InstallAction>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  const mountedRef = useRef(true);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const entryGenRef = useRef(0);
  const wasVisibleRef = useRef(false);
  const actionRef = useRef(action);
  actionRef.current = action;
  const checkingRef = useRef(false);
  checkingRef.current = checking;
  const installingRef = useRef(installing);
  installingRef.current = installing;

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const readInstalled = useCallback(async (): Promise<InstalledInfo | null> => {
    if (!native) return null;
    try {
      const info = await invoke<InstalledInfo>("update_info");
      if (!mountedRef.current) return null;
      setInstalled(info);
      return info;
    } catch {
      if (mountedRef.current) setError("暂时无法读取本机版本。");
      return null;
    }
  }, [native]);

  const performCheck = useCallback(async (mode: "silent" | "manual", gen: number) => {
    if (!native) return;
    if (checkingRef.current || installingRef.current) return;
    checkingRef.current = true;
    setChecking(true);
    setSilentCheckFailed(false);
    if (mode === "manual") {
      setError("");
      setStatus("");
      setAction(undefined);
    }
    try {
      const available = await runSingleFlightUpdateCheck(() => invoke<ReleaseInfo | null>("update_check"));
      if (!mountedRef.current || (mode === "silent" && entryGenRef.current !== gen)) return;
      setRelease(available);
      setCheckedClean(!available);
      if (!available && mode === "manual") setStatus("已是当前最新版本。");
    } catch (reason) {
      if (!mountedRef.current || (mode === "silent" && entryGenRef.current !== gen)) return;
      if (mode === "silent") {
        setSilentCheckFailed(true);
      } else {
        setRelease(null);
        setCheckedClean(false);
        setError(errorText(reason, "检查更新失败，请重试。"));
      }
    } finally {
      checkingRef.current = false;
      if (mountedRef.current) setChecking(false);
    }
  }, [native]);

  // 每次真正进入「关于」页且页面处于前台时执行一次对账，并在满足条件时发起单飞静默检查。
  useEffect(() => {
    if (!native) return;
    if (!visible) {
      wasVisibleRef.current = false;
      return;
    }
    if (wasVisibleRef.current) return;

    const gen = ++entryGenRef.current;
    let cancelled = false;

    const runEntry = async () => {
      if (cancelled || !mountedRef.current || !visibleRef.current || entryGenRef.current !== gen) return;
      const info = await readInstalled();
      if (cancelled || !mountedRef.current || !visibleRef.current || entryGenRef.current !== gen || !info) return;
      wasVisibleRef.current = true;
      if (!info.configured || info.updating || info.restart_pending || actionRef.current) return;
      void performCheck("silent", gen);
    };

    if (typeof document !== "undefined" && document.visibilityState !== "visible") {
      const onVis = () => {
        if (document.visibilityState === "visible") {
          document.removeEventListener("visibilitychange", onVis);
          void runEntry();
        }
      };
      document.addEventListener("visibilitychange", onVis);
      return () => {
        cancelled = true;
        document.removeEventListener("visibilitychange", onVis);
      };
    }

    void runEntry();
    return () => { cancelled = true; };
  }, [native, visible, readInstalled, performCheck]);

  // 正在原生后台下载且当前页面可见时按 1s 对账直至完成。
  useEffect(() => {
    if (!native || !visible || !installed?.updating || installing) return;
    const timer = setInterval(() => {
      void readInstalled();
    }, 1000);
    return () => clearInterval(timer);
  }, [native, visible, installed?.updating, installing, readInstalled]);

  // Android 授权页/系统安装器切回前台时对账本机版本，不破坏现有待继续动作。
  useEffect(() => {
    if (!native || !visible || !action || typeof document === "undefined") return;
    const onResume = () => {
      if (document.visibilityState === "visible") void readInstalled();
    };
    document.addEventListener("visibilitychange", onResume);
    return () => document.removeEventListener("visibilitychange", onResume);
  }, [native, visible, action, readInstalled]);

  async function update() {
    if (!release || installing) return;
    setInstalling(true);
    setCancelling(false);
    setAction(undefined);
    setError("");
    setStatus("");
    setProgress(undefined);
    const channel = new Channel<UpdateProgress>();
    channel.onmessage = setProgress;
    try {
      const next = await invoke<InstallAction>("update_install", { progress: channel });
      if (!mountedRef.current) return;
      setAction(next);
      if (next === "restart") setStatus("更新已下载并校验，重启时完成安装。");
      if (next === "permission") setStatus("请在系统设置中允许 T² 安装应用，返回后点击继续安装。");
      if (next === "installer") setStatus("请在系统安装界面确认。取消后可继续使用当前版本。");
      await readInstalled();
    } catch (reason) {
      if (!mountedRef.current) return;
      const message = errorText(reason, "更新失败，请重试。");
      if (message === "已取消更新。") {
        setStatus("已取消本次下载，当前版本仍可正常使用。");
      } else {
        setError(message);
        if (message === "发布版本已变更，请重新检查更新。") {
          setRelease(null);
          setCheckedClean(false);
        }
      }
      await readInstalled();
    } finally {
      if (mountedRef.current) {
        setInstalling(false);
        setCancelling(false);
      }
    }
  }

  async function cancelDownload() {
    if (cancelling) return;
    setCancelling(true);
    try {
      await invoke("update_cancel");
    } catch (reason) {
      if (mountedRef.current) setError(errorText(reason, "暂时无法取消下载。"));
    } finally {
      await readInstalled();
      if (mountedRef.current && !installingRef.current) setCancelling(false);
    }
  }

  function projectLink(releases: boolean) {
    if (!native) {
      window.open(releases ? "https://github.com/Eki-Raku/tango-for-two/releases" : "https://github.com/Eki-Raku/tango-for-two", "_blank", "noopener,noreferrer");
      return;
    }
    void invoke("update_project_link", { releases }).catch(() => onNotice("无法打开 GitHub。", "error"));
  }

  async function restart() {
    if (restarting) return;
    setRestarting(true);
    setError("");
    try {
      await invoke("update_restart");
    } catch (reason) {
      if (mountedRef.current) {
        setError(errorText(reason, "无法重启，请重试。"));
        await readInstalled();
      }
    } finally {
      if (mountedRef.current) setRestarting(false);
    }
  }

  const pending = action === "restart" || Boolean(installed?.restart_pending);
  const updating = installing || Boolean(installed?.updating);
  const platformLabel = formatPlatformLabel(installed?.platform, native);
  const progressInfo = formatDownloadProgress(progress, release?.bytes);
  const releaseSizeLabel = release ? formatDecimalMegabytes(release.bytes) : "";

  const heroStatus = !native
    ? { tone: "neutral" as const, text: "网页客户端" }
    : !installed
      ? { tone: "neutral" as const, text: "正在读取版本信息…" }
      : !installed.configured
        ? { tone: "neutral" as const, text: "未配置应用内更新" }
        : pending
          ? { tone: "accent" as const, text: "新版本已就绪，重启后生效" }
          : updating
            ? { tone: "accent" as const, text: progressInfo.verifying ? "正在校验安装包…" : "正在下载更新…" }
            : checking
              ? { tone: "neutral" as const, text: "正在检查更新…" }
              : release
                ? { tone: "accent" as const, text: `发现新版本 v${release.version}` }
                : silentCheckFailed
                  ? { tone: "warn" as const, text: "暂时无法连接 GitHub 更新源" }
                  : checkedClean
                    ? { tone: "ok" as const, text: "已是最新版本" }
                    : { tone: "neutral" as const, text: "就绪" };

  const showUpdateCard = native && Boolean(release || pending || updating || action || status || error);

  return (
    <div className="settings-system-panel">
      <SceneReady state={native && !installed && !error ? "pending" : "ready"} />

      {/* 产品品牌与版本主卡 */}
      <header className="about-hero-card">
        <div className="about-hero-identity">
          <div className="about-hero-mark">
            <T2Mark variant="primary" />
          </div>
          <div className="about-hero-copy">
            <div className="about-hero-title-row">
              <strong>Tango for Two</strong>
              {native && installed?.version ? (
                <code className="about-version-pill">v{installed.version}</code>
              ) : null}
            </div>
            <div className="about-hero-meta-row">
              <span>{platformLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="about-hero-status" data-tone={heroStatus.tone}>
                <i aria-hidden="true" />
                {heroStatus.text}
              </span>
            </div>
          </div>
        </div>

        <div className="about-hero-actions">
          {native && pending ? (
            <T2Button disabled={restarting} onClick={() => void restart()}>
              <RotateCw aria-hidden="true" className={restarting ? "animate-spin" : ""} />
              {restarting ? "正在安装…" : "立即重启并安装"}
            </T2Button>
          ) : native ? (
            <T2Button
              variant="outline"
              disabled={!installed?.configured || checking || updating}
              onClick={() => void performCheck("manual", entryGenRef.current)}
            >
              <RefreshCw aria-hidden="true" className={checking ? "animate-spin" : ""} />
              {checking ? "正在检查…" : silentCheckFailed ? "重试检查" : "检查更新"}
            </T2Button>
          ) : null}
        </div>
      </header>

      {/* 更新包、更新说明与手动下载/安装控制区 */}
      {showUpdateCard ? (
        <section className="about-release-card" aria-label="应用更新">
          {release ? (
            <div className="about-release-head">
              <div className="about-release-heading">
                <h3>新版本 v{release.version}</h3>
                {releaseSizeLabel ? <span className="about-size-badge">{releaseSizeLabel}</span> : null}
              </div>
              <T2Button variant="ghost" size="sm" onClick={() => projectLink(true)}>
                <ExternalLink aria-hidden="true" />
                GitHub 发布说明
              </T2Button>
            </div>
          ) : null}

          {release?.notes ? (
            <div className="about-release-notes soft-scrollbar">{release.notes}</div>
          ) : null}

          {updating ? (
            <div className="about-progress-box">
              <div className="about-progress-meta">
                <span>{progressInfo.verifying ? "正在校验签名与完整性…" : "正在下载更新包…"}</span>
                <span className="about-progress-numbers">{progressInfo.detail}</span>
              </div>
              <div
                className="about-progress-track"
                role="progressbar"
                aria-label="更新下载进度"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressInfo.determinate ? progressInfo.percent : undefined}
                aria-valuetext={progressInfo.detail}
                data-indeterminate={!progressInfo.determinate || undefined}
              >
                <div
                  className="about-progress-fill"
                  style={progressInfo.determinate ? { width: `${progressInfo.percent}%` } : undefined}
                />
              </div>
            </div>
          ) : null}

          {status ? (
            <p className="about-update-message" role="status">
              {status}
            </p>
          ) : null}
          {error ? (
            <p className="about-update-error" role="alert">
              <ShieldAlert aria-hidden="true" />
              <span>{error}</span>
            </p>
          ) : null}
          {pending && !status ? (
            <p className="about-update-message" role="status">更新已下载并完成校验，点击「立即重启并安装」即可应用。</p>
          ) : null}

          <div className="about-release-actions">
            {updating ? (
              <T2Button variant="outline" disabled={cancelling} onClick={() => void cancelDownload()}>
                {cancelling ? "正在取消…" : "取消下载"}
              </T2Button>
            ) : null}
            {pending ? (
              <T2Button disabled={restarting} onClick={() => void restart()}>
                {restarting ? "正在安装…" : "立即重启并安装"}
              </T2Button>
            ) : null}
            {release && !pending && !updating ? (
              <T2Button onClick={() => void update()}>
                {action ? null : <Download aria-hidden="true" />}
                {action ? "继续安装" : releaseSizeLabel ? `下载更新（${releaseSizeLabel}）` : "下载更新"}
              </T2Button>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* 相关入口（保证正常状态与非原生状态下版面平衡） */}
      <div className="about-links-grid" role="group" aria-label="项目与版本信息">
        <button type="button" className="about-link-card" onClick={() => projectLink(false)}>
          <div>
            <strong>GitHub 项目主页</strong>
            <span>查看开源仓库与项目说明</span>
          </div>
          <ExternalLink aria-hidden="true" />
        </button>
        <button type="button" className="about-link-card" onClick={() => projectLink(true)}>
          <div>
            <strong>GitHub 发布记录</strong>
            <span>查看各版本更新日志与历史安装包</span>
          </div>
          <ExternalLink aria-hidden="true" />
        </button>
      </div>

      {/* 底部收敛的折叠技术诊断条 */}
      <Diagnostics
        backendPath={backendPath}
        onNotice={onNotice}
        native={native}
        installed={installed}
        platformLabel={platformLabel}
      />
    </div>
  );
}
