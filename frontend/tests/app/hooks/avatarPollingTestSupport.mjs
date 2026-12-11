import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// 执行真实 hook，只替换网络、React 调度和时钟；不访问账号或模型。
export function createPollingFixture(load, initialOptions = {}) {
  const source = readFileSync(process.env.AVATAR_POLLING_SOURCE || new URL("../../../app/hooks/useAvatarGenerationTasks.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const slots = [], effects = [], pending = [], timers = new Map(), listeners = new Map();
  let cursor = 0, dirty = true, mounted = true, now = 0, timerId = 0, view;
  let options = { enabled: true, roleId: 42, backendPath: "https://offline.example.test", pollMs: 20, ...initialOptions };
  let owner = { live: true };
  let captureOwner = () => { const captured = owner; return () => captured.live; };
  const calls = [], starts = [];
  const equal = (a, b) => a?.length === b?.length && a.every((v, i) => Object.is(v, b[i]));
  const memo = (fn, deps) => {
    const i = cursor++;
    if (!slots[i] || !equal(slots[i].deps, deps)) slots[i] = { deps, value: fn() };
    return slots[i].value;
  };
  const window = {
    setTimeout: (callback, delay) => { const id = ++timerId; timers.set(id, { callback, due: now + delay }); return id; },
    clearTimeout: id => timers.delete(id),
    addEventListener: (type, callback) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(callback); },
    removeEventListener: (type, callback) => listeners.get(type)?.delete(callback),
    dispatchEvent: event => { for (const callback of [...listeners.get(event.type) || []]) callback(event); },
  };
  const dependencies = {
    react: {
      useRef: initial => slots[cursor++] ??= { current: initial },
      useState: initial => {
        const i = cursor++;
        if (!slots[i]) slots[i] = { value: initial };
        return [slots[i].value, value => {
          if (!mounted) return;
          const next = typeof value === "function" ? value(slots[i].value) : value;
          if (!Object.is(next, slots[i].value)) { slots[i].value = next; dirty = true; }
        }];
      },
      useMemo: memo,
      useCallback: (fn, deps) => memo(() => fn, deps),
      useEffect: (fn, deps) => {
        const i = cursor++;
        if (!effects[i] || !equal(effects[i].deps, deps)) pending.push(() => {
          effects[i]?.cleanup?.(); effects[i] = { deps, cleanup: fn() };
        });
      },
    },
    "~/hooks/useUiRequestOwner": { useUiRequestOwner: () => captureOwner },
    "~/lib/api-error": { errorUserMessage: (error, fallback) => error?.message || fallback },
    "~/lib/api": { roleApi: {
      fetchAvatarGenerationStatus: (...args) => { calls.push(args); return load(calls.length, ...args); },
      startAvatarGeneration: async role => { starts.push(role); return { task_id: "new", role_id: role, state: "pending", phase: "queued" }; },
    } },
  };
  const exports = {};
  new Function("require", "exports", "window", compiled)(name => {
    assert.ok(name in dependencies, `unexpected dependency ${name}`); return dependencies[name];
  }, exports, window);
  const render = () => {
    if (!mounted) return view;
    cursor = 0; dirty = false; view = exports.useAvatarGenerationTasks(options);
    pending.splice(0).forEach(fn => fn()); return view;
  };
  const settle = async () => {
    for (let i = 0; i < 20; i++) { await Promise.resolve(); if (dirty) render(); }
    return view;
  };
  const advance = async ms => {
    const until = now + ms;
    for (let steps = 0; steps < 2000; steps++) {
      const next = [...timers].filter(([, t]) => t.due <= until).sort((a, b) => a[1].due - b[1].due)[0];
      if (!next) { now = until; return settle(); }
      now = next[1].due; timers.delete(next[0]); next[1].callback(); await settle();
    }
    assert.fail("unbounded polling");
  };
  render();
  return { calls, starts, settle, advance, view: () => view,
    event: async type => { window.dispatchEvent(new Event(type)); return settle(); },
    change: async next => {
      owner.live = false; owner = { live: true }; captureOwner = () => { const captured = owner; return () => captured.live; };
      options = { ...options, ...next }; render(); return settle();
    },
    unmount: () => { mounted = false; owner.live = false; effects.forEach(effect => effect?.cleanup?.()); },
    timers: () => timers.size,
  };
}
