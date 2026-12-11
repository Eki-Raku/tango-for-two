import { getStoredAuthTokenSnapshot } from "~/lib/auth-tokens";

// 偏移只属于收到响应时的会话；交互节流、网络超时和认证仍用真实时钟。
let offsetMs = 0;
let simulated = false;
let clockSession = "";

function currentSession(): string {
  const { backendScope, sessionId, accessToken } = getStoredAuthTokenSnapshot();
  return accessToken && sessionId ? JSON.stringify([backendScope, sessionId]) : "";
}

export function syncBusinessClock(response: Response): void {
  clockSession = currentSession();
  const raw = response.headers.get("X-T2-Simulation-Time");
  const next = raw === null ? null : Number(raw);
  simulated = Boolean(clockSession) && next !== null && Number.isFinite(next);
  offsetMs = simulated ? next! * 1000 - Date.now() : 0;
  if (typeof window !== "undefined") window.dispatchEvent(new Event("t2-business-clock"));
}

export function businessNow(): number {
  return Date.now() + (isSimulationClock() ? offsetMs : 0);
}

export function businessDate(): Date {
  return new Date(businessNow());
}

export function isSimulationClock(): boolean {
  return simulated && clockSession === currentSession();
}
