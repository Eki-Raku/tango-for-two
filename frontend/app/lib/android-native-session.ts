import { invoke as tauriInvoke, isTauri } from "@tauri-apps/api/core";
import {
  AUTH_SESSION_CHANGED_EVENT, getStoredAuthTokenSnapshot, setStoredAuthTokens,
  type StoredAuthTokenSnapshot,
} from "./auth-tokens";
import { withAuthSessionMutationLock } from "./auth-session-mutation";

export type AndroidSessionView = {
  backendScope: string; accountId: string; sessionId: string;
  accessToken: string; refreshToken: string; generation: number; credentialRevision: number;
};
type NativeIdentity = {
  backendScope: string; accountId: string; sessionId: string;
};
type NativeStatus = { generation: number; scope: NativeIdentity | null; pendingClearScope?: NativeIdentity | null };
let latest: AndroidSessionView | null = null;
let queue: Promise<unknown> = Promise.resolve();
let installed = false;

/** 原生桥或安全存储暂时不可用时保留现有登录，允许页面正常重试。 */
export class AndroidSessionUnavailableError extends Error {
  constructor() { super("暂时无法读取本机登录状态，请稍后重试"); this.name = "AndroidSessionUnavailableError"; }
}

/** 只记录固定错误分类，禁止输出IPC参数、令牌或原始错误正文。 */
async function invoke<T = void>(command: string, args?: Record<string, unknown>): Promise<T> {
  try { return await tauriInvoke<T>(command, args); }
  catch (error) {
    const code = String(error);
    const known = ["native_auth_transient", "native_auth_terminal", "native_auth_invalid", "native_session_replaced"];
    const category = known.includes(code) ? code
      : /not allowed|denied|permission/i.test(code) ? "native_ipc_denied"
      : /not found|unknown command|no handler/i.test(code) ? "native_ipc_command_missing"
      : /invalid args|missing required key/i.test(code) ? "native_ipc_invalid_arguments"
      : "native_ipc_unavailable";
    console.warn(`[t2-native-auth] ${category}`);
    void window.T2NativeBridge?.reportNativeSessionFailure?.(category).catch(() => {});
    if (code === "native_auth_transient" || !known.includes(code)) throw new AndroidSessionUnavailableError();
    throw error;
  }
}

/** 仅返回当前页面登录匹配的原生版本，隐私关闭无需等待凭据同步。 */
export function currentAndroidSession(): AndroidSessionView | null {
  const current = getStoredAuthTokenSnapshot();
  if (!latest || current.backendScope !== latest.backendScope || current.sessionId !== latest.sessionId) return null;
  return latest;
}

/** 仅Android原生HTTPS会话采用原生传输，网页与macOS保持原路径。 */
export function usesAndroidNativeSession(): boolean {
  if (typeof window === "undefined" || !isTauri()
    || typeof navigator === "undefined" || !/Android/i.test(navigator.userAgent)) return false;
  const tokens = getStoredAuthTokenSnapshot();
  return Boolean(tokens.sessionId && tokens.backendScope.startsWith("https://"));
}

/** 页面内身份变更与原生同步串行，旧回调不得重新安装已退出的凭据。 */
function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const next = queue.catch(() => {}).then(operation);
  queue = next.catch(() => {});
  return next;
}

/** 逐版本比较本地快照，避免等待IPC期间借用另一登录的令牌。 */
function unchanged(expected: StoredAuthTokenSnapshot): boolean {
  const current = getStoredAuthTokenSnapshot();
  return current.backendScope === expected.backendScope && current.sessionId === expected.sessionId
    && current.tokenVersion === expected.tokenVersion && current.refreshToken === expected.refreshToken;
}

/** 允许同一sid正常轮换，账号或后端切换必须取消原请求。 */
function sameLogin(expected: StoredAuthTokenSnapshot): boolean {
  const current = getStoredAuthTokenSnapshot();
  return current.backendScope === expected.backendScope && current.sessionId === expected.sessionId;
}

/** 只将同一登录的权威原生凭据写回既有凭据存储，旧轮换结果直接丢弃。 */
export async function adoptAndroidCredentials(view: AndroidSessionView, expected: StoredAuthTokenSnapshot): Promise<void> {
  await withAuthSessionMutationLock(expected.backendScope, () => {
    if (!unchanged(expected) || view.backendScope !== expected.backendScope || view.sessionId !== expected.sessionId) return;
    if (latest && (view.generation < latest.generation
      || (view.generation === latest.generation && view.credentialRevision < latest.credentialRevision))) return;
    latest = view;
    if (view.accessToken !== expected.accessToken || view.refreshToken !== expected.refreshToken) {
      setStoredAuthTokens(view, view.backendScope);
    }
  });
}

/** 登录切换和清除会话先排入原生失效队列，不允许旧流继续向下一账号投递。 */
function installSessionListener(): void {
  if (installed || !usesAndroidNativeSession()) return;
  installed = true;
  window.addEventListener(AUTH_SESSION_CHANGED_EVENT, () => {
    const old = latest;
    const current = getStoredAuthTokenSnapshot();
    if (!old || (old.backendScope === current.backendScope && old.sessionId === current.sessionId)) return;
    void serialize(async () => {
      await invoke("android_auth_invalidate", {
        generation: old.generation, backendScope: old.backendScope, sessionId: old.sessionId,
      });
      if (latest === old) latest = null;
    }).catch(() => {});
  });
}

/** API发送前读取原生最新令牌；同会话后台轮换可采用，换账号则终止旧请求。 */
export async function synchronizeAndroidSession(expected = getStoredAuthTokenSnapshot()): Promise<AndroidSessionView> {
  installSessionListener();
  return serialize(async () => {
    if (!sameLogin(expected) || !expected.backendScope.startsWith("https://") || !expected.sessionId) {
      throw new Error("native_session_replaced");
    }
    const status = await invoke<NativeStatus>("android_auth_status");
    if (!sameLogin(expected)) throw new Error("native_session_replaced");
    const before = getStoredAuthTokenSnapshot();
    const view = await invoke<AndroidSessionView>("android_auth_synchronize", {
      generation: status.generation, credentials: before,
    });
    if (!sameLogin(expected)) {
      // 同步在本地退出前已进入原生时，撤销它而不碰新登录。
      await invoke("android_auth_invalidate", {
        generation: view.generation, backendScope: view.backendScope, sessionId: view.sessionId,
      }).catch(() => {});
      throw new Error("native_session_replaced");
    }
    await adoptAndroidCredentials(view, getStoredAuthTokenSnapshot());
    return view;
  });
}

/** 原生与页面共用同一个刷新锁，不再由WebView另发刷新请求。 */
export async function refreshAndroidSession(backendPath: string, refreshToken: string): Promise<AndroidSessionView> {
  const expected = getStoredAuthTokenSnapshot();
  if (expected.backendScope !== backendPath.replace(/\/$/, "") || expected.refreshToken !== refreshToken) {
    throw new Error("native_session_replaced");
  }
  const view = await synchronizeAndroidSession(expected);
  return invoke<AndroidSessionView>("android_auth_refresh", {
    generation: view.generation, backendScope: view.backendScope, sessionId: view.sessionId, refreshToken,
  });
}

/** 显式退出在删除页面凭据之前等待原生失效；失败时保留原生门禁错误。 */
export async function invalidateAndroidSession(expected = getStoredAuthTokenSnapshot()): Promise<void> {
  if (!usesAndroidNativeSession()) return;
  return serialize(async () => {
    const status = await invoke<NativeStatus>("android_auth_status");
    const target = status.scope || status.pendingClearScope;
    if (!target || target.backendScope !== expected.backendScope || target.sessionId !== expected.sessionId) return;
    await invoke("android_auth_invalidate", {
      generation: status.generation, backendScope: expected.backendScope, sessionId: expected.sessionId,
    });
    latest = null;
  });
}

/** 保留同步发起人的身份，再把同一会话的原生轮换令牌交给请求层。 */
export async function androidRequestCredentials(expected: StoredAuthTokenSnapshot): Promise<StoredAuthTokenSnapshot> {
  if (!expected.sessionId || !expected.backendScope.startsWith("https://")) return expected;
  await synchronizeAndroidSession(expected);
  const current = getStoredAuthTokenSnapshot();
  if (current.backendScope !== expected.backendScope || current.sessionId !== expected.sessionId) {
    const error = new Error("request session is no longer current");
    error.name = "RequestSessionMismatchError";
    throw error;
  }
  return current;
}
