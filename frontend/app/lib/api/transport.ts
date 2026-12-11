import { invoke } from "@tauri-apps/api/core";
import { getStoredAuthTokens } from "~/lib/auth-tokens";
import { normalizeBackendScope } from "~/lib/runtime-config-core";
import { isNativeGame } from "~/lib/native-game-runtime";
import { isNativeGameSessionFenced } from "~/lib/native-game-auth";

export { isNativeGame };

export interface Transport {
  request(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export const httpTransport: Transport = {
  request: (input, init) => fetch(input, init),
};

export type NativeIdentity = {
  generation: number;
  backendScope: string;
  accountId: string;
  sessionId: string;
};

export type LocalGameStatus = {
  identity: NativeIdentity | null;
  readReady: boolean;
};

export function localGameReadsEnabled(): boolean {
  return isNativeGame();
}

export function readLocalGameStatus(): Promise<LocalGameStatus> {
  return invoke<LocalGameStatus>("local_game_status");
}

export function supportsLocalGameRead(method: string, path: string): boolean {
  return (method === "GET" && path === "/role/list")
    || (method === "POST" && path === "/chat/history");
}

export function sameNativeIdentity(left: NativeIdentity, right: NativeIdentity | null): boolean {
  return Boolean(right && left.generation === right.generation && left.backendScope === right.backendScope
    && left.accountId === right.accountId && left.sessionId === right.sessionId);
}

export class LocalGameSessionChangedError extends Error {
  constructor() {
    super("local game session is no longer current");
    this.name = "LocalGameSessionChangedError";
  }
}

export function assertNativeSessionCurrent(backendScope: string, sessionId: string, signal?: AbortSignal): void {
  signal?.throwIfAborted();
  if (!sessionId || getStoredAuthTokens(backendScope).sessionId !== sessionId
    || isNativeGameSessionFenced({ backendScope, sessionId })) {
    throw new LocalGameSessionChangedError();
  }
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms));
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Waits briefly when native game storage is still finalizing a fresh login,
 * while failing closed immediately if a conflicting session or fenced state is observed.
 */
export async function awaitNativeIdentity(options: {
  backendScope: string;
  sessionId: string;
  signal?: AbortSignal;
  pinnedIdentity?: NativeIdentity;
  timeoutMs?: number;
  pollMs?: number;
}): Promise<NativeIdentity> {
  const { backendScope, sessionId, signal, pinnedIdentity, timeoutMs = 1500, pollMs = 25 } = options;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    assertNativeSessionCurrent(backendScope, sessionId, signal);
    const status = await readLocalGameStatus();
    assertNativeSessionCurrent(backendScope, sessionId, signal);
    const identity = status.identity;
    if (identity && (
      identity.backendScope !== backendScope
      || identity.sessionId !== sessionId
      || (pinnedIdentity && !sameNativeIdentity(pinnedIdentity, identity))
    )) {
      throw new LocalGameSessionChangedError();
    }
    if (status.readReady && identity) return identity;
    if (Date.now() >= deadline) throw new LocalGameSessionChangedError();
    await sleepAbortable(Math.min(pollMs, Math.max(1, deadline - Date.now())), signal);
  }
}

export async function assertNativeIdentityUnchanged(
  identity: NativeIdentity,
  backendScope: string,
  sessionId: string,
  signal?: AbortSignal,
): Promise<void> {
  assertNativeSessionCurrent(backendScope, sessionId, signal);
  const after = await readLocalGameStatus();
  assertNativeSessionCurrent(backendScope, sessionId, signal);
  if (!after.readReady || !sameNativeIdentity(identity, after.identity)) {
    throw new LocalGameSessionChangedError();
  }
}

/** Maps explicitly supported reads to a domain IPC command. No URL or bearer crosses this boundary. */
export class TauriIpcTransport implements Transport {
  constructor(private readonly backendScope: string, private readonly sessionId: string) {}

  async request(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const apiPrefix = `${normalizeBackendScope(this.backendScope)}/api`;
    const path = url.href.slice(apiPrefix.length);
    if (!url.href.startsWith(`${apiPrefix}/`) || !supportsLocalGameRead(method, path)) {
      throw new Error("unsupported local game request");
    }

    assertNativeSessionCurrent(this.backendScope, this.sessionId, init?.signal ?? undefined);
    const { identity, readReady } = await readLocalGameStatus();
    assertNativeSessionCurrent(this.backendScope, this.sessionId, init?.signal ?? undefined);
    if (!identity || identity.backendScope !== this.backendScope || identity.sessionId !== this.sessionId) {
      throw new LocalGameSessionChangedError();
    }
    if (!readReady) throw new Error("local game storage is not ready");

    const result = await invoke<unknown>("local_game_read", {
      method, path, body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      expectedGeneration: identity.generation, backendScope: identity.backendScope,
      accountId: identity.accountId, sessionId: identity.sessionId,
    });
    assertNativeSessionCurrent(this.backendScope, this.sessionId, init?.signal ?? undefined);
    const after = await readLocalGameStatus();
    assertNativeSessionCurrent(this.backendScope, this.sessionId, init?.signal ?? undefined);
    if (!after.readReady || !sameNativeIdentity(identity, after.identity)) throw new LocalGameSessionChangedError();

    return Response.json(result);
  }
}
