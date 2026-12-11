import { execFile, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { request as httpRequest } from "node:http";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import type { Plugin } from "vite";

const exec = promisify(execFile);
const localApi = /^\/api\/(?:system\/config$|(?:role|character\/workshop|relationship|chat|memory|schedule|proactive|tasks|user\/stickers)(?:\/|$)|character\/\d+\/(?:bond|relationship-debug|life-snapshot)$|features\/availability$|events\/stream$|assets\/t2-dev-media\/)/;
export const loopbackHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;
const maxUpload = 25 * 1024 * 1024;

type Host = { backend: URL; token: string; origin: string };

function apiError(response: ServerResponse, status: number, msg: string) {
  if (response.destroyed || response.writableEnded) return;
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify({ code: status * 100 + 1, msg, data: null }));
}

function eventAccount(request: IncomingMessage): string | undefined {
  // This claim is a display label for local SSE events. It does not grant access
  // to the host or select an account database.
  const bearer = request.headers.authorization?.match(/^Bearer ([^ ]+)$/i)?.[1];
  const cookie = request.headers.cookie?.match(/(?:^|;\s*)t2_access_token=([^;]+)/)?.[1];
  const claims = (bearer || cookie)?.match(/^[\w-]+\.([\w-]+)\.[\w-]+$/)?.[1];
  if (!claims) return;
  try {
    const payload = JSON.parse(Buffer.from(claims, "base64url").toString("utf8"));
    const id = payload.user_id ?? payload.sub;
    if ((typeof id === "string" || Number.isSafeInteger(id)) && /^[\w.-]{1,128}$/.test(String(id))) return String(id);
  } catch {
    // An opaque token is valid for the cloud proxy and supplies no local label.
  }
}

async function uploadBody(request: IncomingMessage, contentType: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxUpload) throw new RangeError("upload exceeds local limit");
    chunks.push(chunk);
  }
  const body = new Uint8Array(Buffer.concat(chunks));
  const form = await new Response(body, { headers: { "Content-Type": contentType } }).formData();
  const fields: Record<string, string> = Object.create(null);
  const files = new Map<string, { name: string; length: number }>();
  const contents: Buffer[] = [];
  for (const [key, value] of form) {
    if (key in fields || files.has(key)) throw new Error("duplicate form field");
    if (typeof value === "string") fields[key] = value;
    else {
      files.set(key, { name: value.name, length: value.size });
      contents.push(Buffer.from(await value.arrayBuffer()));
    }
  }
  // Preserve binary files without a second multipart parser in the Rust host.
  const metadata = Buffer.from(JSON.stringify({ fields, files: [...files] }));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(metadata.length);
  const encoded = Buffer.concat([length, metadata, ...contents]);
  if (encoded.length > maxUpload) throw new RangeError("upload exceeds local limit");
  return encoded;
}

export function browserDevHost(frontendRoot: string): Plugin {
  return {
    name: "t2-browser-dev-host",
    apply: "serve",
    configureServer(server) {
      // This host owns one synthetic account. Keep real account traffic outside its proxy.
      const apiProxy = server.config.server.proxy?.["/api"];
      const upstream = typeof apiProxy === "string" ? apiProxy : apiProxy?.target;
      if (!upstream || !loopbackHost.test(new URL(String(upstream)).host)) {
        throw new Error("SQLite 预览需要将 VITE_T2_BACKEND_URL 指向本机隔离账号服务");
      }
      const lifetime = new AbortController();
      let child: ChildProcess | undefined;
      let startup: Promise<Host> | undefined;
      const stop = () => {
        lifetime.abort();
        child?.stdin?.end();
        process.removeListener("exit", stop);
      };
      process.once("exit", stop);
      server.httpServer?.once("close", stop);

      async function launch(origin: string): Promise<Host> {
        const { stdout } = await exec("cargo", ["build", "--locked", "-p", "t2-e2e-host", "--message-format=json"], {
          cwd: resolve(frontendRoot, ".."), signal: lifetime.signal, maxBuffer: 16 * 1024 * 1024,
        });
        const executable = stdout.trim().split("\n").map(line => JSON.parse(line))
          .find(message => message.reason === "compiler-artifact" && message.target?.name === "t2-e2e-host" && message.executable)?.executable;
        if (!executable) throw new Error("Cargo did not report the SQLite host executable");
        lifetime.signal.throwIfAborted();
        const processHandle = spawn(executable, [origin, "--browser-dev"], {
          env: { ...process.env, T2_E2E_DATA_DIR: process.env.T2_BROWSER_DEV_DATA_DIR || "" },
          stdio: ["pipe", "pipe", "inherit"],
        });
        child = processHandle;
        processHandle.once("close", () => {
          if (child === processHandle) {
            child = undefined;
            startup = undefined;
          }
        });
        const lines = createInterface({ input: processHandle.stdout });
        const ready = new AbortController();
        const signal = AbortSignal.any([ready.signal, lifetime.signal, AbortSignal.timeout(10_000)]);
        try {
          const [line] = await Promise.race([
            once(lines, "line", { signal }),
            once(processHandle, "close", { signal }).then(() => {
              throw new Error("SQLite host exited during startup");
            }),
          ]);
          const { backend, token } = JSON.parse(line);
          if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(backend) || !/^[a-f0-9]{32}$/.test(token)) {
            throw new Error("Invalid SQLite host handshake");
          }
          return { backend: new URL(backend), token, origin };
        } catch (error) {
          processHandle.kill("SIGINT");
          throw error;
        } finally {
          ready.abort();
          lines.close();
        }
      }

      function start(origin: string) {
        startup ??= launch(origin).catch(error => {
          startup = undefined;
          if (!lifetime.signal.aborted) server.config.logger.error(`[t2-browser-dev-host] ${String(error)}`);
          throw error;
        });
        return startup;
      }

      // A cold Cargo build can take time. Warm it as soon as Vite opens its listener.
      server.httpServer?.once("listening", () => {
        const address = server.httpServer?.address();
        if (typeof address === "object" && address && /^(?:127\.0\.0\.1|::1)$/.test(address.address)) {
          void start(`http://127.0.0.1:${address.port}`).catch(() => {});
        }
      });

      server.middlewares.use((request, response, next) => {
        const path = request.url?.split("?", 1)[0];
        if (!path || !localApi.test(path)) return next();
        const host = request.headers.host || "";
        const scheme = server.config.server.https ? "https" : "http";
        const origin = request.headers.origin;
        const remote = request.socket.remoteAddress || "";
        if (!loopbackHost.test(host) || !/^(?:(?:::ffff:)?127\.0\.0\.1|::1)$/.test(remote)
            || (origin && origin !== `${scheme}://${host}`)
            || request.headers["sec-fetch-site"] === "cross-site") {
          apiError(response, 403, "端内开发接口仅接受本机同源请求");
          return;
        }

        const contentType = request.headers["content-type"];
        const originPort = request.socket.localPort;
        void (async () => {
          const local = await start(`http://127.0.0.1:${originPort}`);
          if (response.destroyed || lifetime.signal.aborted) return;
          let upload: Buffer | undefined;
          if (contentType?.startsWith("multipart/form-data")) {
            try {
              upload = await uploadBody(request, contentType);
            } catch (error) {
              const large = error instanceof RangeError;
              apiError(response, large ? 413 : 400, large ? "上传文件过大" : "无效的上传表单");
              return;
            }
          }
          if (response.destroyed || lifetime.signal.aborted) return;

          const account = path === "/api/events/stream" ? eventAccount(request) : undefined;
          const upstream = httpRequest(local.backend, {
            path: request.url, method: request.method, signal: lifetime.signal,
            headers: {
              origin: local.origin,
              authorization: `Bearer ${local.token}`,
              ...(contentType && { "content-type": upload ? "application/octet-stream" : contentType }),
              ...(upload ? { "content-length": upload.length }
                : request.headers["content-length"] && { "content-length": request.headers["content-length"] }),
              ...(request.headers["last-event-id"] && { "last-event-id": request.headers["last-event-id"] }),
              ...(account && { "x-t2-dev-event-account": account }),
            },
          }, incoming => {
            const headers = { ...incoming.headers };
            delete headers["access-control-allow-origin"];
            response.writeHead(incoming.statusCode || 502, headers);
            response.flushHeaders();
            incoming.on("error", () => response.destroy());
            incoming.pipe(response);
          });
          upstream.on("error", () => apiError(response, 502, "端内开发宿主连接已中断"));
          response.once("close", () => upstream.destroy());
          if (upload) upstream.end(upload);
          else request.pipe(upstream);
        })().catch(() => apiError(response, 503, "端内开发宿主启动失败，请查看 Vite 日志"));
      });
    },
  };
}
