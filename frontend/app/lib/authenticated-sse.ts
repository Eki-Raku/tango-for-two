import { createParser, type EventSourceMessage } from "eventsource-parser";
import { isTauri } from "@tauri-apps/api/core";

import {
  type AuthRefreshResult,
  clearAuthSessionIfRequestTokensCurrent,
  refreshAccessTokenSingleFlight,
} from "~/lib/auth-session";
import { getStoredAuthTokens } from "~/lib/auth-tokens";
import { usesAndroidNativeSession } from "./android-native-session";
import { connectAndroidRealtime } from "./android-native-realtime";
import { officialRequestOrigin } from "./official-services";

const INITIAL_RECONNECT_DELAY_MS = 1_000;
const MAX_RECONNECT_DELAY_MS = 30_000;
const MAX_EVENT_BUFFER_CHARS = 1024 * 1024;
// The server sends an idle heartbeat every 15 seconds.
const STREAM_IDLE_TIMEOUT_MS = 45_000;

export type AuthenticatedSseOptions = {
  backendPath: string;
  onEvent: (event: EventSourceMessage) => void;
  onOpen?: () => void;
  onReconnecting?: () => void;
  fetchImpl?: typeof fetch;
  refresh?: () => Promise<AuthRefreshResult>;
  sleep?: (delayMs: number, signal: AbortSignal) => Promise<void>;
};

export type AuthenticatedSseConnection = {
  close: () => void;
  done: Promise<void>;
};

class TerminalSseAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TerminalSseAuthError";
  }
}

function abortableSleep(delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, delayMs);
    signal.addEventListener("abort", finish, { once: true });
  });
}

export async function consumeAuthenticatedSseOnce(
  options: AuthenticatedSseOptions & { signal?: AbortSignal; onActivity?: () => void },
  allowAuthRetry = true,
): Promise<void> {
  const requestTokens = getStoredAuthTokens(options.backendPath);
  const accessToken = requestTokens.accessToken;
  if (!accessToken) {
    throw new TerminalSseAuthError("SSE requires an authenticated session");
  }

  const fetchImpl = options.fetchImpl || fetch;
  const origin = isTauri()
    ? await officialRequestOrigin(options.backendPath, "/api/events/stream")
    : options.backendPath;
  const response = await fetchImpl(`${origin}/api/events/stream`, {
    method: "GET",
    headers: {
      Accept: "text/event-stream",
      Authorization: `Bearer ${accessToken}`,
    },
    cache: "no-store",
    redirect: "error",
    signal: options.signal,
  });
  options.onActivity?.();

  if (response.status === 401) {
    if (allowAuthRetry) {
      const refresh = options.refresh || (() => refreshAccessTokenSingleFlight(options.backendPath));
      const refreshResult = await refresh();
      if (refreshResult === "refreshed") {
        return consumeAuthenticatedSseOnce(options, false);
      }
      if (refreshResult === "terminal-failure") {
        throw new TerminalSseAuthError("SSE refresh token was rejected");
      }
      if (refreshResult === "session-replaced") {
        throw new TerminalSseAuthError("SSE session was replaced");
      }
      throw new Error("SSE token refresh is temporarily unavailable");
    }
    if (await clearAuthSessionIfRequestTokensCurrent(
      requestTokens,
      "sse-access-token-rejected-after-refresh",
      options.backendPath,
    )) {
      throw new TerminalSseAuthError("SSE access token was rejected after refresh");
    }
    throw new Error("SSE access token was superseded while retrying");
  }
  if (!response.ok) {
    throw new Error(`SSE request failed (${response.status})`);
  }
  if (!response.body) {
    throw new Error("SSE response did not include a stream body");
  }

  options.onOpen?.();
  const parser = createParser({
    maxBufferSize: MAX_EVENT_BUFFER_CHARS,
    onEvent: options.onEvent,
  });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      options.onActivity?.();
      parser.feed(decoder.decode(value, { stream: true }));
    }
    parser.feed(decoder.decode());
    parser.reset({ consume: true });
  } finally {
    reader.releaseLock();
  }
}

export function connectAuthenticatedSse(options: AuthenticatedSseOptions): AuthenticatedSseConnection {
  if (!options.fetchImpl && usesAndroidNativeSession() && options.backendPath.startsWith("https://")) {
    return connectAndroidRealtime(options);
  }
  const controller = new AbortController();
  let closed = false;
  let reconnectDelayMs = INITIAL_RECONNECT_DELAY_MS;
  const sleep = options.sleep || abortableSleep;
  let requestController: AbortController | undefined;
  let retryController: AbortController | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let lastActivityAt = 0;
  const recordActivity = () => {
    lastActivityAt = Date.now();
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => requestController?.abort(), STREAM_IDLE_TIMEOUT_MS);
  };
  const resume = (event: Event) => {
    if (event.type !== "online" && typeof document !== "undefined" && document.hidden) return;
    reconnectDelayMs = INITIAL_RECONNECT_DELAY_MS;
    retryController?.abort();
    // Timers can be suspended while the device sleeps. Check elapsed time on resume.
    if (requestController && Date.now() - lastActivityAt >= STREAM_IDLE_TIMEOUT_MS) {
      requestController.abort();
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
  }
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", resume);

  const done = (async () => {
    while (!closed) {
      requestController = new AbortController();
      recordActivity();
      try {
        await consumeAuthenticatedSseOnce({
          ...options,
          signal: requestController.signal,
          onActivity: recordActivity,
          onOpen: () => {
            reconnectDelayMs = INITIAL_RECONNECT_DELAY_MS;
            options.onOpen?.();
          },
        });
        if (!closed) options.onReconnecting?.();
      } catch (error) {
        if (closed || controller.signal.aborted) return;
        if (error instanceof TerminalSseAuthError) return;
        options.onReconnecting?.();
      } finally {
        if (idleTimer) clearTimeout(idleTimer);
        requestController = undefined;
      }
      if (closed || controller.signal.aborted) return;
      const retry = new AbortController();
      retryController = retry;
      try {
        await sleep(reconnectDelayMs, retry.signal);
        if (!retry.signal.aborted) reconnectDelayMs = Math.min(reconnectDelayMs * 2, MAX_RECONNECT_DELAY_MS);
      } catch (error) {
        if (!retry.signal.aborted) throw error;
      } finally {
        retryController = undefined;
      }
    }
  })().finally(() => {
    if (typeof window !== "undefined") {
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", resume);
    }
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", resume);
  });

  return {
    close: () => {
      if (closed) return;
      closed = true;
      controller.abort();
      requestController?.abort();
      retryController?.abort();
    },
    done,
  };
}
