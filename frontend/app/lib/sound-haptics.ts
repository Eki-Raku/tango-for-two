import { useCallback, useEffect, useState } from "react";

const HAPTICS_STORAGE_KEY = "t2_haptics_enabled";
const FOLEY_STORAGE_KEY = "t2_foley_enabled";
const PREFS_CHANGE_EVENT = "t2:sound-haptics-change";

export interface SoundHapticsPreferences {
  /** 触觉震动反馈：移动端默认开启，桌面与不支持环境静默降级 */
  hapticsEnabled: boolean;
  /** 纸感交互微音效：全局默认关闭（D7 默认静音原则） */
  foleyEnabled: boolean;
}

function isCoarseTouchEnvironment(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia?.("(any-pointer: coarse)").matches === true ||
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "")
  );
}

export function readSoundHapticsPreferences(): SoundHapticsPreferences {
  if (typeof window === "undefined") {
    return { hapticsEnabled: true, foleyEnabled: false };
  }
  try {
    const rawHaptics = window.localStorage.getItem(HAPTICS_STORAGE_KEY);
    const rawFoley = window.localStorage.getItem(FOLEY_STORAGE_KEY);
    return {
      hapticsEnabled: rawHaptics === null ? true : rawHaptics === "true",
      foleyEnabled: rawFoley === "true",
    };
  } catch {
    return { hapticsEnabled: isCoarseTouchEnvironment(), foleyEnabled: false };
  }
}

export function writeSoundHapticsPreferences(
  patch: Partial<SoundHapticsPreferences>,
): SoundHapticsPreferences {
  const current = readSoundHapticsPreferences();
  const next: SoundHapticsPreferences = {
    hapticsEnabled: patch.hapticsEnabled ?? current.hapticsEnabled,
    foleyEnabled: patch.foleyEnabled ?? current.foleyEnabled,
  };
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(HAPTICS_STORAGE_KEY, String(next.hapticsEnabled));
      window.localStorage.setItem(FOLEY_STORAGE_KEY, String(next.foleyEnabled));
    } catch {
      // Ignore storage quota / private mode failures
    }
    window.dispatchEvent(new CustomEvent(PREFS_CHANGE_EVENT, { detail: next }));
  }
  return next;
}

export function triggerT2Haptic(kind: "light" | "send" | "switch" = "light"): void {
  if (typeof window === "undefined") return;
  const { hapticsEnabled } = readSoundHapticsPreferences();
  if (!hapticsEnabled) return;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      const pattern = kind === "send" ? 12 : kind === "switch" ? 8 : 6;
      navigator.vibrate(pattern);
    }
  } catch {
    // Graceful no-op on desktop / unsupported browsers
  }
}

let sharedAudioCtx: AudioContext | null = null;

export function triggerT2Foley(kind: "paper" | "switch" | "send" = "paper"): void {
  if (typeof window === "undefined") return;
  const { foleyEnabled } = readSoundHapticsPreferences();
  if (!foleyEnabled) return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    const ctx = sharedAudioCtx;
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;
    const duration = kind === "paper" ? 0.028 : 0.022;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(kind === "send" ? 320 : kind === "switch" ? 260 : 210, now);
    osc.frequency.exponentialRampToValueAtTime(110, now + duration);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.016, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  } catch {
    // Graceful no-op when audio context is blocked
  }
}

export function useSoundHapticsPreferences() {
  const [prefs, setPrefs] = useState<SoundHapticsPreferences>(() =>
    readSoundHapticsPreferences(),
  );

  useEffect(() => {
    const sync = () => setPrefs(readSoundHapticsPreferences());
    window.addEventListener(PREFS_CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(PREFS_CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const setHapticsEnabled = useCallback((hapticsEnabled: boolean) => {
    const next = writeSoundHapticsPreferences({ hapticsEnabled });
    setPrefs(next);
    if (hapticsEnabled) triggerT2Haptic("switch");
  }, []);

  const setFoleyEnabled = useCallback((foleyEnabled: boolean) => {
    const next = writeSoundHapticsPreferences({ foleyEnabled });
    setPrefs(next);
    if (foleyEnabled) triggerT2Foley("switch");
  }, []);

  return {
    ...prefs,
    setHapticsEnabled,
    setFoleyEnabled,
  };
}
