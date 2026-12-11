import { useEffect, useRef, useState } from "react";
import { request } from "~/lib/api/core";
import { errorUserMessage, isApiError } from "~/lib/api-error";
import { readWithinDeadline, type BoundedRead } from "~/lib/read-within-deadline";
import type { OptionalToggle } from "~/pages/Capabilities/capabilityNodes";

export const optionalCapabilityPaths = {
  interest: "interest-project",
  sharing: "sharing-capability",
  recall: "deep-recall",
} as const;

type Setting = { enabled: boolean; lineage_id: string; revision?: string | number };

export function readCapability<T>(
  path: string,
  roleId: number,
  backendPath: string | undefined,
  ticket: BoundedRead,
  timeout = "能力读取超时，请重新读取",
) {
  return readWithinDeadline(ticket, () => request<T>(`/proactive/${path}?role_id=${roleId}`, {
    backendPath,
    signal: ticket.controller.signal,
  }), timeout);
}

export function saveCapabilitySetting<T>(
  path: string,
  roleId: number,
  state: Pick<Setting, "revision" | "lineage_id">,
  enabled: boolean,
  backendPath: string | undefined,
  signal: AbortSignal,
) {
  return request<T>(`/proactive/${path}`, {
    method: "PUT",
    backendPath,
    signal,
    body: {
      role_id: roleId,
      lineage_id: state.lineage_id,
      enabled,
      ...(state.revision !== undefined ? { expected_revision: state.revision } : {}),
    },
  });
}

export type CapabilitySettingProps<T> = {
  roleId: number;
  backendPath?: string;
  refreshRevision?: number;
  onSaved?: () => void;
  onPendingChange?: (pending: boolean) => void;
  workspace?: boolean;
  toggleControl?: OptionalToggle;
  onStateChange?: (state: T) => void;
};

export function useCapabilitySetting<T extends Setting>(
  path: string,
  timeout: string,
  {
    roleId, backendPath, refreshRevision = 0, onSaved, onPendingChange, toggleControl, onStateChange,
    recoverWorld = false, pageError = "",
  }: CapabilitySettingProps<T> & { recoverWorld?: boolean; pageError?: string },
) {
  const [state, setState] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [dismissedError, setDismissedError] = useState("");
  const [worldNotice, setWorldNotice] = useState("");
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const active = useRef<AbortController | null>(null);
  const recoveringWorld = useRef(false);
  const reload = () => setRevision(value => value + 1);

  useEffect(() => {
    onPendingChange?.(reading || busy || !!error);
    return () => onPendingChange?.(false);
  }, [reading, busy, error, onPendingChange]);

  useEffect(() => { setState(null); }, [roleId, backendPath]);

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    const recovering = recoveringWorld.current;
    recoveringWorld.current = false;
    setError("");
    setDismissedError("");
    setBusy(false);
    setReading(true);
    // 读取可以独立超时，面板继续保留上次确认的数据及保存请求的取消能力。
    const ticket = { controller: new AbortController(), timedOut: false };
    const stop = () => ticket.controller.abort();
    controller.signal.addEventListener("abort", stop, { once: true });
    void readCapability<T>(path, roleId, backendPath, ticket, timeout)
      .then(value => {
        if (controller.signal.aborted) return;
        setState(value);
        onStateChange?.(value);
        if (recovering) setWorldNotice("记录已变化，已重新读取设置");
      })
      .catch(reason => {
        if (controller.signal.aborted) return;
        setWorldNotice("");
        setError(errorUserMessage(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setReading(false);
      });
    return () => {
      controller.abort();
      controller.signal.removeEventListener("abort", stop);
    };
  }, [roleId, backendPath, refreshRevision, revision, onStateChange, path, timeout]);

  async function toggle(enabled: boolean) {
    const controller = active.current;
    if (!state || busy || reading || !controller || controller.signal.aborted) return;
    setBusy(true);
    setError("");
    setDismissedError("");
    try {
      const value = await saveCapabilitySetting<T>(path, roleId, state, enabled, backendPath, controller.signal);
      if (controller.signal.aborted) return;
      setState(value);
      onStateChange?.(value);
      onSaved?.();
    } catch (reason) {
      if (controller.signal.aborted) return;
      const message = errorUserMessage(reason);
      setError(message);
      if (recoverWorld && isApiError(reason) && reason.errorCode === "COMMON-9009") {
        recoveringWorld.current = true;
        setWorldNotice(message);
        reload();
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return {
    state, error, reading, busy, reload,
    switchProps: {
      checked: toggleControl?.enabled ?? Boolean(state?.enabled),
      disabled: reading || Boolean(error) || (toggleControl ? toggleControl.disabled : !state || busy),
      "aria-busy": toggleControl?.busy ?? (busy || reading),
      onCheckedChange: (enabled: boolean) => toggleControl ? toggleControl.onChange(enabled) : void toggle(enabled),
    },
    toast: {
      message: error !== dismissedError && error !== pageError ? error : worldNotice,
      onDismiss: () => { setDismissedError(error); setWorldNotice(""); },
    },
  };
}
