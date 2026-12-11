import { useCallback, useEffect, useRef, useState } from "react";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";
import { errorUserMessage, isApiError } from "~/lib/api-error";
import type { BasePoint } from "~/lib/api";
import { request } from "~/lib/api/core";

type Snapshot = { revision: string; values: BasePoint };

export function useRelationshipDebug(
  roleId: number,
  backendPath: string,
  available: boolean,
  open: boolean,
  onSaved: (previousRevision: string, revision: string) => void,
) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [draft, setDraft] = useState<Partial<BasePoint>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [conflict, setConflict] = useState(false);
  const running = useRef<symbol | null>(null);
  const captureOwner = useUiRequestOwner(roleId, backendPath, available);
  const path = `/character/${roleId}/relationship-debug`;
  const dirty = available && Object.keys(draft).length > 0;

  const reload = useCallback(async () => {
    if (!available || running.current) return;
    const isCurrent = captureOwner();
    const operation = Symbol();
    running.current = operation;
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const data = await request<Snapshot>(path, { method: "GET", backendPath });
      if (isCurrent()) {
        setSnapshot(data);
        setDraft({});
        setConflict(false);
      }
    } catch (cause) {
      if (isCurrent()) setError(errorUserMessage(cause, "无法读取当前关系状态"));
    } finally {
      if (running.current === operation) {
        running.current = null;
        setBusy(false);
      }
    }
  }, [available, backendPath, captureOwner, path]);

  useEffect(() => {
    running.current = null;
    setSnapshot(null);
    setDraft({});
    setError("");
    setSaved(false);
    setConflict(false);
    setBusy(false);
    setSaving(false);
  }, [captureOwner]);

  useEffect(() => {
    if (available && open && !snapshot) void reload();
  }, [available, open, reload, snapshot]);

  async function save() {
    if (!snapshot || !dirty || conflict || running.current) return;
    const isCurrent = captureOwner();
    const operation = Symbol();
    running.current = operation;
    setBusy(true);
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const data = await request<Snapshot>(path, {
        method: "PUT", backendPath, body: { revision: snapshot.revision, values: draft },
      });
      if (!isCurrent()) return;
      setSnapshot(data);
      setDraft({});
      setSaved(true);
      onSaved(snapshot.revision, data.revision);
    } catch (cause) {
      if (isCurrent()) {
        const stale = isApiError(cause) && cause.httpStatus === 409;
        setConflict(stale);
        setError(stale
          ? "当前关系或活动世界已变化。请先撤销未应用修改并重新读取，再调整。"
          : errorUserMessage(cause, "当前关系状态保存失败"));
      }
    } finally {
      if (running.current === operation) {
        running.current = null;
        setBusy(false);
        setSaving(false);
      }
    }
  }

  function change(key: keyof BasePoint, value: number) {
    if (!available || !snapshot || running.current) return;
    setSaved(false);
    setDraft(previous => {
      const next = { ...previous };
      if (value === snapshot.values[key]) delete next[key];
      else next[key] = value;
      return next;
    });
  }

  function discard() {
    if (running.current) return;
    setDraft({});
    if (!conflict) setError("");
  }

  function advanceRevision(previousRevision: string, revision: string) {
    setSnapshot(current => current?.revision === previousRevision ? { ...current, revision } : current);
  }

  return { available, snapshot, draft, dirty, busy, saving, conflict, error, saved, change, save, reload, discard, advanceRevision };
}
