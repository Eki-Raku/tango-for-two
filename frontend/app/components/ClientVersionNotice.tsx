import { T2Disclosure } from "~/components/ui/t2-disclosure";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { T2Button } from "~/components/ui/t2-button";
import { compareClientVersion, createClientVersionCheck, currentDocumentUrl, loadedClientCommit } from "~/lib/client-version";

export function ClientVersionNotice() {
  const location = useLocation();
  const [published, setPublished] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const checkRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    const watcher = createClientVersionCheck({ loaded: loadedClientCommit, onPublished: setPublished });
    const checkVisible = () => {
      if (document.visibilityState === "visible") void watcher.check();
    };
    checkRef.current = watcher.check;
    document.addEventListener("visibilitychange", checkVisible);
    window.addEventListener("pageshow", checkVisible);
    const timer = window.setInterval(checkVisible, 60_000);
    checkVisible();
    return () => {
      checkRef.current = null;
      document.removeEventListener("visibilitychange", checkVisible);
      window.removeEventListener("pageshow", checkVisible);
      window.clearInterval(timer);
      watcher.dispose();
    };
  }, []);

  useEffect(() => {
    if (document.visibilityState === "visible") void checkRef.current?.();
  }, [location.key, location.pathname, location.search, location.hash]);

  useEffect(() => { setCollapsed(false); }, [published]);

  if (compareClientVersion(loadedClientCommit, published) !== "different") return null;
  const href = typeof window === "undefined" ? null : currentDocumentUrl(window.location.href);
  if (!href) return null;

  return (
    <aside className="t2-client-version-notice" aria-label="客户端版本更新" data-collapsed={collapsed}>
      {collapsed ? (
        <T2Button size="sm" onClick={() => setCollapsed(false)}>版本已变化 · 查看</T2Button>
      ) : (
        <>
          <div role="status" aria-live="polite">
            <strong>已发布另一版本</strong>
            <p>本标签页仍在运行原版本。请先处理未保存的内容，再打开已发布版本。</p>
          </div>
          <p>新标签页读取已保存的内容；未保存的编辑、草稿和正在生成的回复仍留在本页，请先在这里处理。</p>
          <T2Disclosure label={"查看版本"}>
            <p>本标签页正在运行的客户端版本 <code>{loadedClientCommit}</code></p>
            <p>检测到的已发布版本 <code>{published}</code></p>
          </T2Disclosure>
          <div className="t2-client-version-actions">
            <T2Button asChild size="sm"><a href={href} target="_blank" rel="noopener">在新标签页打开已发布版本</a></T2Button>
            <T2Button size="sm" variant="ghost" onClick={() => setCollapsed(true)}>稍后</T2Button>
          </div>
        </>
      )}
    </aside>
  );
}
