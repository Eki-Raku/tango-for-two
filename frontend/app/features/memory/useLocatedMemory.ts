import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { currentMemoryScopeKey } from "~/stores/memoryStore";
import { useAuthStore } from "~/stores/authStore";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { request } from "~/lib/api/core";
import type { MemoryRecord } from "~/lib/api";
import { errorUserMessage } from "~/lib/api-error";

export function useLocatedMemory(roleId: number | null | undefined, backendPath?: string) {
  const [params] = useSearchParams();
  const id = Number(params.get("memory_id"));
  const role = Number(params.get("role_id"));
  const requested = roleId === role && Number.isSafeInteger(id) && id > 0 && Number.isSafeInteger(role) && role > 0;
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const worldScope = role ? currentMemoryScopeKey(role) : "";
  const key = `${sessionId}:${backendPath}:${role}:${id}:${worldScope}`;
  const [result, setResult] = useState<{ key: string; record: MemoryRecord | null; diary_date: string | null; error: string } | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!requested) return;
    const control = new AbortController();
    setResult(null);
    async function load() {
      try {
        if (control.signal.aborted) return;
        const data = await request<{ record: MemoryRecord; diary_date: string | null }>(`/memory/entry/${id}/location?role_id=${role}`, { method: "GET", backendPath, expectedSessionId: sessionId, signal: control.signal });
        if (!control.signal.aborted) setResult({ key, ...data, error: "" });
      } catch (reason) {
        if (!control.signal.aborted) setResult({ key, record: null, diary_date: null, error: errorUserMessage(reason, "无法定位该记忆，记录可能已调整或不再保留") });
      }
    }
    void load();
    return () => control.abort();
  }, [key, requested, role, id, roleId, backendPath, sessionId, revision]);
  const current = requested && result?.key === key ? result : null;
  const replaceRecord = (record: MemoryRecord) => {
    setResult(value => value?.key === key && value.record?.id === record.id
      ? { ...value, record: { ...value.record, ...record } }
      : value);
  };
  return { replaceRecord, dismissError: () => setResult(value => value ? { ...value, error: "" } : value), refresh: () => { setResult(null); setRevision(value => value + 1); }, requested, record: current?.record ?? null, date: current?.diary_date ?? null, error: current?.error ?? "", loading: requested && !current };
}
