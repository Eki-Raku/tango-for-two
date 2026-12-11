import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  applyTheme,
  getStoredThemePreference,
} from "../../../app/lib/runtime-config.ts";

function themeDocument() {
  const classes = new Set();
  const documentElement = {
    classList: {
      add(value) { classes.add(value); },
      remove(...values) { values.forEach((value) => classes.delete(value)); },
      contains(value) { return classes.has(value); },
    },
    dataset: {},
    style: {},
  };
  return { documentElement, cookie: "" };
}

test("system theme paints paper before hydration and stays usable when storage is denied", () => {
  const source = readFileSync(new URL("../../../app/root.tsx", import.meta.url), "utf8");
  const bootScript = source.match(/const themeInitScript = `([^`]+)`;/)?.[1];
  assert.ok(bootScript, "first-paint script must be present");

  const original = {
    window: globalThis.window,
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    Event: globalThis.Event,
  };
  try {
    const stored = new Map([["theme", "dark"]]);
    const document = themeDocument();
    const window = { matchMedia: () => ({ matches: false }), dispatchEvent() {} };
    const navigator = { userAgent: "test", platform: "Linux", maxTouchPoints: 0 };
    const localStorage = { getItem: (key) => stored.get(key) || null };
    new Function("document", "window", "navigator", "localStorage", bootScript)(document, window, navigator, localStorage);
    assert.equal(document.documentElement.dataset.resolvedTheme, "dark");
    assert.equal(document.documentElement.dataset.style, "red-seal");
    assert.equal(document.documentElement.style.backgroundColor, "#171418");

    globalThis.window = window;
    globalThis.document = document;
    globalThis.localStorage = {
      getItem() { throw new Error("storage denied"); },
      setItem() { throw new Error("storage denied"); },
    };
    globalThis.Event = class Event {};
    assert.deepEqual(applyTheme("light"), { resolvedTheme: "light", persisted: false });
    assert.equal(getStoredThemePreference(), "light");
    assert.ok(document.documentElement.classList.contains("light"));
    assert.equal(document.documentElement.style.backgroundColor, "#f5f3f5");
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
});

test("system changes update both ways, preserve fixed preferences, and clean up one listener", async () => {
  const { installSystemThemeListener, syncDocumentTheme } = await import("../../../app/lib/runtime-config.ts");
  const original = { window: globalThis.window, document: globalThis.document, localStorage: globalThis.localStorage };
  const listeners = new Set();
  const media = {
    matches: false,
    addEventListener(type, listener) { assert.equal(type, "change"); listeners.add(listener); },
    removeEventListener(type, listener) { assert.equal(type, "change"); listeners.delete(listener); },
  };
  let notifications = 0;
  let transitions = 0;
  let reduced = true;
  const stored = new Map();
  let stop;
  try {
    globalThis.document = themeDocument();
    document.startViewTransition = () => { transitions++; throw new Error("reduced motion must bypass transition"); };
    globalThis.window = {
      matchMedia: (query) => query.includes("reduced-motion") ? { matches: reduced } : media,
      dispatchEvent(event) { assert.equal(event.type, "app-config-changed"); notifications++; },
    };
    globalThis.localStorage = { getItem: (key) => stored.get(key) || null, setItem: (key, value) => stored.set(key, value) };
    applyTheme("system");
    stop = installSystemThemeListener();
    assert.equal(installSystemThemeListener(), stop);
    assert.equal(listeners.size, 1);
    const change = (dark) => { media.matches = dark; for (const listener of listeners) listener(); };
    const assertTheme = (theme) => {
      assert.equal(document.documentElement.dataset.resolvedTheme, theme);
      assert.ok(document.documentElement.classList.contains(theme));
      assert.equal(document.documentElement.style.colorScheme, theme);
    };
    const before = notifications;
    change(true); assertTheme("dark");
    change(false); assertTheme("light");
    assert.equal(notifications, before + 2);
    assert.equal(stored.get("theme"), "system");
    assert.equal(transitions, 0);
    for (const fixed of ["light", "dark"]) {
      applyTheme(fixed);
      const count = notifications;
      change(true); change(false);
      assertTheme(fixed);
      assert.equal(notifications, count);
    }
    // Browsers without View Transitions still apply the system change directly.
    delete document.startViewTransition;
    reduced = false;
    applyTheme("system");
    change(true); assertTheme("dark");
    stop(); assert.equal(listeners.size, 0);
    change(false); assertTheme("dark");
    stop = installSystemThemeListener();
    assert.equal(listeners.size, 1);
    change(false); assertTheme("light");
    syncDocumentTheme("system");
  } finally {
    stop?.();
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
  }
});

test("animate=false skips View Transition, rapid A->B->A cancels first transition cleanly, and reduced-motion change skips active transition", () => {
  const original = { window: globalThis.window, document: globalThis.document, localStorage: globalThis.localStorage, Event: globalThis.Event };
  const stored = new Map();
  let reducedMatches = false;
  const reducedListeners = new Set();
  const transitions = [];
  try {
    const document = themeDocument();
    document.documentElement.dataset.resolvedTheme = "light";
    document.documentElement.classList.add("light");
    document.documentElement.animate = () => {};
    document.startViewTransition = (update) => {
      let skipped = false;
      let finishResolve;
      const entry = {
        skipped: false,
        update,
        ready: Promise.resolve(),
        finished: new Promise((resolve) => { finishResolve = resolve; }),
        skipTransition() { skipped = true; entry.skipped = true; finishResolve?.(); },
      };
      transitions.push(entry);
      return entry;
    };
    globalThis.document = document;
    globalThis.Event = class Event {};
    globalThis.localStorage = { getItem: (key) => stored.get(key) || null, setItem: (key, value) => stored.set(key, value) };
    globalThis.window = {
      innerWidth: 800,
      innerHeight: 600,
      matchMedia: (query) => query.includes("reduced-motion")
        ? {
            get matches() { return reducedMatches; },
            addEventListener(_t, fn) { reducedListeners.add(fn); },
            removeEventListener(_t, fn) { reducedListeners.delete(fn); },
          }
        : { matches: false },
      dispatchEvent() {},
    };

    // animate: false (used by mobile segmented buttons) never starts a View Transition
    applyTheme("dark", { animate: false });
    assert.equal(transitions.length, 0);
    assert.equal(document.documentElement.dataset.resolvedTheme, "dark");
    assert.equal(document.documentElement.dataset.themeInk, undefined);

    // Rapid dark -> light -> dark before update callback commits starts only 1 transition and skips cleanly
    applyTheme("light");
    assert.equal(transitions.length, 1);
    assert.equal(document.documentElement.dataset.resolvedTheme, "dark");
    applyTheme("dark");
    assert.equal(transitions.length, 1, "DOM still dark so reverting to dark must not start a second transition");
    assert.equal(transitions[0].skipped, true);
    assert.equal(document.documentElement.dataset.resolvedTheme, "dark");
    assert.equal(document.documentElement.dataset.themeInk, undefined);
    // Late superseded callback must not clobber DOM
    transitions[0].update();
    assert.equal(document.documentElement.dataset.resolvedTheme, "dark");

    // Reduced-motion turning true mid-transition skips active transition
    applyTheme("light");
    assert.equal(transitions.length, 2);
    assert.equal(document.documentElement.dataset.themeInk, "running");
    reducedMatches = true;
    for (const listener of reducedListeners) listener({ matches: true });
    assert.equal(transitions[1].skipped, true);
    assert.equal(document.documentElement.dataset.themeInk, undefined);
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
  }
});
