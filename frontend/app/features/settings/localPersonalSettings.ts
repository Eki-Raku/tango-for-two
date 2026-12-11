import { invoke } from "@tauri-apps/api/core";
import { isNativeGameSessionFenced } from "~/lib/native-game-auth";
import { getStoredAuthTokens } from "~/lib/auth-tokens";
import { normalizeBackendScope } from "~/lib/runtime-config-core";
import { readLocalGameStatus, type NativeIdentity } from "~/lib/api/transport";
export { localGameReadsEnabled as localPersonalSettingsEnabled } from "~/lib/api/transport";

export function isPersonalSettingsPath(path: string): boolean {
  return path === "/my/models" || path.startsWith("/my/models/") || path === "/personal-usage";
}

export async function requestLocalPersonalSettings<T>({
  path, method, body, backendPath, accountId, sessionId, signal,
}: {
  path: string;
  method: string;
  body?: unknown;
  backendPath: string;
  accountId?: string;
  sessionId?: string | null;
  signal?: AbortSignal;
}): Promise<T> {
  const backendScope = normalizeBackendScope(backendPath);
  function assertCurrent() {
    signal?.throwIfAborted();
    if (!sessionId || !accountId || getStoredAuthTokens(backendScope).sessionId !== sessionId
      || isNativeGameSessionFenced({ backendScope, sessionId })) {
      throw new Error("账号会话已变更");
    }
  }
  function checkIdentity(identity: NativeIdentity | null): NativeIdentity {
    assertCurrent();
    if (!identity || identity.accountId !== accountId || identity.sessionId !== sessionId || identity.backendScope !== backendScope) {
      throw new Error("本机账号会话暂不可用");
    }
    return identity;
  }

  assertCurrent();
  const identity = checkIdentity((await readLocalGameStatus()).identity);
  const result = await invoke<T>("local_personal_settings", { path, method, body: body ?? null, identity })
    .catch((error: unknown) => {
      throw new Error(typeof error === "string" && /^[\u3000-\u9fffA-Za-z0-9\s.,:;!?()（）/_-]{1,120}$/.test(error)
        ? error : "本机设置暂不可用");
    });
  const after = checkIdentity((await readLocalGameStatus()).identity);
  if (identity.generation !== after.generation) throw new Error("账号会话已变更");
  return result;
}
