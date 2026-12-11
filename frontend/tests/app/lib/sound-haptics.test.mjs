import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  readSoundHapticsPreferences,
  triggerT2Foley,
  triggerT2Haptic,
  writeSoundHapticsPreferences,
} from "../../../app/lib/sound-haptics.ts";

function installMockEnvironment({ reducedMotion = false, vibrate, AudioContextImpl } = {}) {
  const previousWindow = globalThis.window;
  const previousNavigator = globalThis.navigator;
  const storage = new Map();
  const events = [];

  const mockWindow = {
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
    },
    matchMedia: (query) => ({
      matches: query === "(prefers-reduced-motion: reduce)" ? reducedMotion : false,
    }),
    dispatchEvent: (event) => events.push(event.type),
    ...(AudioContextImpl ? { AudioContext: AudioContextImpl } : {}),
  };

  Object.defineProperty(globalThis, "window", { value: mockWindow, configurable: true, writable: true });
  Object.defineProperty(globalThis, "navigator", {
    value: { userAgent: "Mobile Safari", ...(vibrate ? { vibrate } : {}) },
    configurable: true,
    writable: true,
  });

  return {
    storage,
    events,
    restore() {
      if (previousWindow === undefined) delete globalThis.window;
      else Object.defineProperty(globalThis, "window", { value: previousWindow, configurable: true, writable: true });
      if (previousNavigator === undefined) delete globalThis.navigator;
      else Object.defineProperty(globalThis, "navigator", { value: previousNavigator, configurable: true, writable: true });
    },
  };
}

test("sound foley defaults to muted while preferences persist and broadcast changes", (t) => {
  assert.deepEqual(readSoundHapticsPreferences(), { hapticsEnabled: true, foleyEnabled: false });
  const env = installMockEnvironment();
  t.after(() => env.restore());

  assert.deepEqual(readSoundHapticsPreferences(), { hapticsEnabled: true, foleyEnabled: false });

  const updated = writeSoundHapticsPreferences({ hapticsEnabled: false, foleyEnabled: true });
  assert.deepEqual(updated, { hapticsEnabled: false, foleyEnabled: true });
  assert.equal(env.storage.get("t2_haptics_enabled"), "false");
  assert.equal(env.storage.get("t2_foley_enabled"), "true");
  assert.deepEqual(env.events, ["t2:sound-haptics-change"]);
  assert.deepEqual(readSoundHapticsPreferences(), { hapticsEnabled: false, foleyEnabled: true });
});

test("triggerT2Haptic respects toggle, reduced motion, and unsupported browsers", (t) => {
  const vibrated = [];
  const env = installMockEnvironment({ vibrate: (ms) => vibrated.push(ms) });
  t.after(() => env.restore());

  triggerT2Haptic("send");
  triggerT2Haptic("switch");
  triggerT2Haptic("light");
  assert.deepEqual(vibrated, [12, 8, 6]);

  writeSoundHapticsPreferences({ hapticsEnabled: false });
  triggerT2Haptic("send");
  assert.deepEqual(vibrated, [12, 8, 6]);

  const reducedEnv = installMockEnvironment({ reducedMotion: true, vibrate: (ms) => vibrated.push(ms) });
  triggerT2Haptic("send");
  reducedEnv.restore();
  assert.deepEqual(vibrated, [12, 8, 6]);

  const unsupportedEnv = installMockEnvironment({ vibrate: () => { throw new Error("blocked"); } });
  assert.doesNotThrow(() => triggerT2Haptic("send"));
  unsupportedEnv.restore();
});

test("triggerT2Foley stays silent unless explicitly enabled and falls back cleanly", (t) => {
  let audioCreated = 0;
  class BrokenAudioContext {
    constructor() {
      audioCreated += 1;
      throw new Error("autoplay blocked");
    }
  }
  const env = installMockEnvironment({ AudioContextImpl: BrokenAudioContext });
  t.after(() => env.restore());

  triggerT2Foley("paper");
  assert.equal(audioCreated, 0);

  writeSoundHapticsPreferences({ foleyEnabled: true });
  assert.doesNotThrow(() => triggerT2Foley("send"));
  assert.equal(audioCreated, 1);
});

test("chat send, live assistant delivery, and T2Switch wire D7 feedback helpers", () => {
  const chatSource = readFileSync(new URL("../../../app/pages/Chat/Chat.tsx", import.meta.url), "utf8");
  const cursorSource = readFileSync(new URL("../../../app/pages/Chat/useChatReadCursor.ts", import.meta.url), "utf8");
  const switchSource = readFileSync(new URL("../../../app/components/ui/t2-switch.tsx", import.meta.url), "utf8");

  assert.match(chatSource, /triggerT2Haptic\("send"\)/);
  assert.match(chatSource, /triggerT2Foley\("send"\)/);
  assert.match(cursorSource, /triggerT2Haptic\("light"\)/);
  assert.match(cursorSource, /triggerT2Foley\("paper"\)/);
  assert.match(switchSource, /triggerT2Haptic\("switch"\)/);
  assert.match(switchSource, /triggerT2Foley\("switch"\)/);
});
