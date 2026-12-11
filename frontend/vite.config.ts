import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { frontendBuildTarget } from "./scripts/build-target.mjs";
import { auditRenderedModules } from "./scripts/audit-build-target.mjs";
import { resolveFrontendBackendUrl } from "./scripts/frontend-backend-config.mjs";
import { loadPublicBrand, validatePublicBrand } from "./scripts/public-brand.mjs";
import { resolveBuildCommit } from "./scripts/build-commit.mjs";
import { browserDevHost, loopbackHost } from "./scripts/browser-dev-host.ts";

function resolveAppVersion(): string {
  try {
    const cargo = readFileSync(resolve(import.meta.dirname, "../app/src-tauri/Cargo.toml"), "utf8");
    const match = cargo.match(/^version\s*=\s*"([^"]+)"/m);
    if (match?.[1]) return match[1].trim();
  } catch {
    // Fallback when frontend is built standalone without the Tauri workspace.
  }
  return "0.1.0";
}

const buildTarget = frontendBuildTarget();
const publicBrand = validatePublicBrand(loadPublicBrand(), {
  // Production entrypoints run validate-public-brand.mjs before Vite. Keep
  // React Router type generation usable while the launch name is unresolved.
  production: process.env.GAME_PUBLIC_BRAND_PRODUCTION === "1",
});

function developmentRuntimeConfig(): Plugin {
  const configuredBrowserPath = String(
    process.env.VITE_T2_BROWSER_BACKEND_URL
      || loadEnv("development", import.meta.dirname, "VITE_T2_").VITE_T2_BROWSER_BACKEND_URL
      || resolveFrontendBackendUrl(),
  ).trim();
  return {
    name: "t2-development-runtime-config",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const requestPath = request.url?.split("?", 1)[0];
        // Chrome DevTools probes this URL automatically; bypass React Router to avoid noisy 404 logs.
        if (requestPath?.startsWith("/.well-known/")) {
          response.statusCode = 404;
          response.setHeader("Content-Type", "application/json; charset=utf-8");
          response.end("{}");
          return;
        }
        if (requestPath === "/t2-build-version.json") {
          response.setHeader("Content-Type", "application/json; charset=utf-8");
          response.setHeader("Cache-Control", "no-store");
          response.end(JSON.stringify({ component: "frontend", commit: resolveBuildCommit() }));
          return;
        }
        if (request.url === "/e2e/chat-composer-layout.html" || request.url === "/e2e/interaction-modes.html") {
          const fixture = readFileSync(resolve(import.meta.dirname, request.url.slice(1)), "utf8");
          void server.transformIndexHtml(request.url, fixture).then((html) => {
            response.setHeader("Content-Type", "text/html; charset=utf-8");
            response.setHeader("Cache-Control", "no-store");
            response.end(html);
          });
          return;
        }
        if (requestPath !== "/t2-config.json") {
          next();
          return;
        }
        const requestHost = request.headers.host;
        const scheme = server.config.server.https ? "https" : "http";
        const backendPath = requestHost && loopbackHost.test(requestHost)
          && /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/i.test(configuredBrowserPath)
          ? `${scheme}://${requestHost}`
          : configuredBrowserPath;
        response.setHeader("Content-Type", "application/json; charset=utf-8");
        response.setHeader("Cache-Control", "no-store");
        response.end(JSON.stringify({ backendPath }));
      });
    },
  };
}

function targetModuleAudit(): Plugin {
  return {
    name: "t2-target-module-audit",
    apply: "build",
    generateBundle(_options, bundle) {
      const rendered = Object.values(bundle).flatMap(file => file.type === "chunk"
        ? Object.entries(file.modules).filter(([, module]) => module.renderedLength > 0).map(([id]) => id)
        : []);
      auditRenderedModules(buildTarget, rendered);
    },
  };
}

export default defineConfig({
  define: {
    __GAME_PUBLIC_BRAND__: JSON.stringify(publicBrand),
    __T2_CLIENT_BUILD_COMMIT__: JSON.stringify(resolveBuildCommit()),
    __T2_APP_VERSION__: JSON.stringify(resolveAppVersion()),
  },
  envPrefix: "VITE_T2_",
  resolve: {
    tsconfigPaths: true,
    dedupe: ["react", "react-dom"],
    alias: {
      "@t2/tokens": resolve(import.meta.dirname, "app/design-system/tokens"),
      "@t2/ui": resolve(import.meta.dirname, "app/design-system/ui"),
    },
  },
  optimizeDeps: {
    include: [
      "react",
      "react-dom",
      "react-dom/client",
      "react/jsx-runtime",
      "react/jsx-dev-runtime",
      "react-router",
      "react-router/dom",
      "zustand",
      "zustand/middleware",
      "lucide-react",
      "@radix-ui/react-slot",
      "class-variance-authority",
      "clsx",
      "tailwind-merge",
      // 以下依赖只在懒加载页面里引用；不预先列出时，dev 首次进入这些页面会触发二次预构建，
      // 已加载的旧 chunk 与新 chunk 各带一份 React，报 “reading 'useContext'”。
      "framer-motion",
      "radix-ui",
      "react-image-crop",
      "d3-force",
      "eventsource-parser",
      "@tauri-apps/api/core",
      "@tauri-apps/api/event",
      "zod",
      "react-day-picker",
      "react-day-picker/locale",
    ],
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    watch: {
      ignored: ["**/build-game-app/**", "**/build-console/**"],
    },
    fs: { allow: [import.meta.dirname, realpathSync(resolve(import.meta.dirname, "node_modules"))] },
    proxy: {
      "/api": {
        target: resolveFrontendBackendUrl(),
        changeOrigin: true,
      },
      "/public-assets/": {
        target: resolveFrontendBackendUrl(),
        changeOrigin: true,
      },
    },
  },
  plugins: [
    process.env.T2_BROWSER_DEV_SQLITE === "1" && browserDevHost(import.meta.dirname),
    developmentRuntimeConfig(),
    tailwindcss(),
    reactRouter(),
    targetModuleAudit(),
  ],
});
