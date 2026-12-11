import { useNativeEntryNavigation } from "~/realtime/useNativeEntryNavigation";
import { ClientVersionNotice } from "~/components/ClientVersionNotice";
import { isRouteErrorResponse, Links, Meta, Outlet, Scripts, ScrollRestoration, useLocation, useRouteError } from "react-router";
import { ErrorBoundary as RenderBoundary, PageError } from "~/components/ErrorBoundary";
import "./app.css";
import { useEffect, type ReactNode } from "react";
import { publicBrand } from "~/branding/publicBrand";
/* Synchronous first-paint theme: keep the values aligned with runtime-config & style registry. */
const themeInitScript = `(function(){var root=document.documentElement;function g(n){try{var m=document.cookie.match(new RegExp('(?:^|; )'+n+'=([^;]*)'));return m?decodeURIComponent(m[1]):null;}catch(e){return null;}}function l(n){try{return localStorage.getItem(n);}catch(e){return null;}}var p=l('theme')||g('t2_theme')||root.dataset.themePreference;if(p!=='light'&&p!=='dark'&&p!=='system')p='system';var m=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches;var r=p==='system'?(m?'dark':'light'):p;root.classList.remove('light','dark');root.classList.add(r);root.dataset.style=root.dataset.style||'red-seal';root.dataset.themePreference=p;root.dataset.resolvedTheme=r;root.dataset.themeReady='true';root.style.colorScheme=r;root.style.backgroundColor=r==='dark'?'#171418':'#f5f3f5';try{var ua=navigator.userAgent,pf=navigator.platform||'',os='unknown';if(/Mac/.test(pf)&&!/iPhone|iPad|iPod/.test(ua))os='macos';else if(/iPhone|iPad|iPod/.test(ua)||(/Mac/.test(pf)&&navigator.maxTouchPoints>1))os='ios';else if(/Win/.test(pf))os='windows';else if(/Android/.test(ua))os='android';else if(/Linux/.test(pf))os='linux';root.dataset.os=os;}catch(e){}})()`;

export function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN" data-realm="game" data-style="red-seal" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="color-scheme" content="light dark" />
        <title>{publicBrand.public_name}</title>
        {/* 品牌标识：SVG 主源 + 老浏览器 ICO 兼容 + iOS touch icon */}
        <link rel="icon" type="image/svg+xml" href={publicBrand.favicon_path} />
        <link rel="alternate icon" type="image/x-icon" href="/favicon.ico" />
        <link rel="apple-touch-icon" sizes="180x180" href="/brand/app-180.png" />
        <link rel="manifest" href="/site.webmanifest" />
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
        <script dangerouslySetInnerHTML={{ __html: `fetch('/t2-config.json').then(function(r){return r.json()}).then(function(c){if(c.backendPath){var l=document.createElement('link');l.rel='preconnect';l.href=new URL(c.backendPath).origin;l.crossOrigin='anonymous';document.head.appendChild(l)}}).catch(function(){})` }} />
        <Meta />
        <Links />
      </head>
      <body className="antialiased bg-background text-foreground">
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export function ErrorBoundary() {
  const error = useRouteError();
  return <PageError missing={isRouteErrorResponse(error) && error.status === 404} />;
}

export default function Root() {
  const { key } = useLocation();
  useNativeEntryNavigation();
  useEffect(() => {
    const report = (event: Event) => {
      if (import.meta.env.DEV) console.error("页面运行异常", event);
      else console.error("页面运行异常", event.type);
    };
    window.addEventListener("error", report);
    window.addEventListener("unhandledrejection", report);
    return () => {
      window.removeEventListener("error", report);
      window.removeEventListener("unhandledrejection", report);
    };
  }, []);
  return (
    <RenderBoundary resetKey={key}>
      <Outlet />
      <ClientVersionNotice />
    </RenderBoundary>
  );
}
