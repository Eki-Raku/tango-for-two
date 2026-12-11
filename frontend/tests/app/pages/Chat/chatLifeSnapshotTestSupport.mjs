import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

/** 执行真实 hook，只替换 React 调度、内存时钟和 API，不访问业务服务。 */
export function createLifeSnapshotFixture(loadSnapshot, loadPresence = async () => null) {
  const source = readFileSync(new URL("../../../../app/pages/Chat/useChatLifeSnapshot.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const slots = [], effects = [], pendingEffects = [], timers = new Map(), listeners = new Map(), calls = [], presenceCalls = [];
  let cursor = 0, dirty = false, mounted = true, now = 1_800_000_000_000, timerId = 0, view;
  let options = { accountId: "synthetic", backendPath: "https://offline.example.test", roleId: 7, remoteReady: true };
  let sessionId = "synthetic-session", owner = { live: true };
  let captureOwner = () => { const captured = owner; return () => captured.live; };
  const presenceSource = readFileSync(new URL("../../../../app/stores/chat/presenceParsing.ts", import.meta.url), "utf8");
  const presenceCode = ts.transpileModule(presenceSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const presenceExports = {};
  class FixtureDate extends Date { static now() { return now; } }
  new Function("require", "exports", "Date", presenceCode)(name => {
    assert.equal(name, "~/lib/business-clock"); return { businessNow: () => now };
  }, presenceExports, FixtureDate);
  const state = { loadedRoleId: 7, requestedRoleId: 7, rolePresence: presenceExports.makeAvailablePresence(),
    applyRolePresenceStatus: value => { state.rolePresence = presenceExports.presenceFromStatusApi(value); dirty = true; } };
  const equal = (a, b) => a?.length === b?.length && a.every((value, i) => Object.is(value, b[i]));
  const eventTarget = {
    addEventListener: (type, fn) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
    removeEventListener: (type, fn) => listeners.get(type)?.delete(fn),
  };
  const window = { ...eventTarget,
    setTimeout: (fn, delay) => { const id = ++timerId; timers.set(id, { fn, due: now + delay }); return id; },
    clearTimeout: id => timers.delete(id),
    setInterval: (fn, delay) => { const id = ++timerId; timers.set(id, { fn, due: now + delay, repeat: delay }); return id; },
    clearInterval: id => timers.delete(id),
  };
  const deadlineSource = readFileSync(new URL("../../../../app/lib/read-within-deadline.ts", import.meta.url), "utf8");
  const deadlineCode = ts.transpileModule(deadlineSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const deadlineExports = {};
  new Function("exports", "window", deadlineCode)(deadlineExports, window);
  const document = { ...eventTarget, visibilityState: "visible" };
  const resumeSource = readFileSync(new URL("../../../../app/lib/visible-resume.ts", import.meta.url), "utf8");
  const resumeCode = ts.transpileModule(resumeSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const resumeExports = {};
  new Function("exports", "window", "document", "performance", resumeCode)(resumeExports, window, document, { now: () => now });
  const store = selector => selector(state); store.getState = () => state;
  const dependencies = {
    react: {
      useRef: initial => slots[cursor++] ??= { current: initial },
      useState: initial => {
        const i = cursor++;
        if (!slots[i]) slots[i] = { value: typeof initial === "function" ? initial() : initial };
        return [slots[i].value, value => {
          if (!mounted) return;
          const next = typeof value === "function" ? value(slots[i].value) : value;
          if (!Object.is(next, slots[i].value)) { slots[i].value = next; dirty = true; }
        }];
      },
      useCallback: (fn, deps) => {
        const i = cursor++;
        if (!slots[i] || !equal(slots[i].deps, deps)) slots[i] = { deps, value: fn };
        return slots[i].value;
      },
      useEffect: (fn, deps) => {
        const i = cursor++;
        if (!effects[i] || !equal(effects[i].deps, deps)) pendingEffects.push({ i, fn, deps });
      },
    },
    "~/lib/api": {
      characterApi: { lifeSnapshot: (...args) => { calls.push(args); return loadSnapshot(calls.length, ...args); } },
      chatApi: { fetchRolePresenceStatus: (...args) => { presenceCalls.push(args); return loadPresence(presenceCalls.length, ...args); } },
    },
    "~/lib/business-clock": { businessNow: () => now },
    "~/lib/read-within-deadline": deadlineExports,
    "~/lib/visible-resume": resumeExports,
    "~/hooks/useUiRequestOwner": { useUiRequestOwner: () => captureOwner },
    "~/lib/account-scope": { selectCurrentAuthSessionId: () => sessionId },
    "~/stores/authStore": { useAuthStore: selector => selector({}) },
    "~/stores/chatStore": { useChatStore: store },
  };
  const exports = {};
  new Function("require", "exports", "window", "document", compiled)(name => {
    assert.ok(name in dependencies, `unexpected dependency ${name}`); return dependencies[name];
  }, exports, window, document);
  const render = () => {
    if (!mounted) return;
    cursor = 0; dirty = false; view = exports.useChatLifeSnapshot(options);
    const changes = pendingEffects.splice(0);
    changes.forEach(({ i }) => effects[i]?.cleanup?.());
    changes.forEach(({ i, fn, deps }) => { effects[i] = { deps, cleanup: fn() }; });
  };
  const settle = async () => {
    for (let i = 0; i < 40; i++) { await Promise.resolve(); if (dirty) render(); }
    return view;
  };
  const advance = async ms => {
    const until = now + ms;
    for (let i = 0; i < 100; i++) {
      const next = [...timers].filter(([, timer]) => timer.due <= until).sort((a, b) => a[1].due - b[1].due)[0];
      if (!next) { now = until; return settle(); }
      now = next[1].due;
      if (next[1].repeat) next[1].due += next[1].repeat;
      else timers.delete(next[0]);
      next[1].fn(); await settle();
    }
    assert.fail("unbounded life refresh timers");
  };
  render();
  return { calls, presenceCalls, settle, advance, view: () => view,
    timeout: exports.LIFE_SNAPSHOT_READ_TIMEOUT_MS ?? 15_000,
    event: async (type, detail) => { for (const fn of [...listeners.get(type) || []]) fn({ type, detail }); return settle(); },
    header: () => state.rolePresence,
    change: async next => {
      owner.live = false; owner = { live: true }; captureOwner = () => { const captured = owner; return () => captured.live; };
      if (next.sessionId) sessionId = next.sessionId;
      options = { ...options, ...next }; state.loadedRoleId = options.roleId; state.requestedRoleId = options.roleId; render(); return settle();
    },
    unmount: () => { mounted = false; owner.live = false; effects.forEach(effect => effect?.cleanup?.()); },
    timers: () => timers.size,
    listenerCount: () => [...listeners.values()].reduce((sum, callbacks) => sum + callbacks.size, 0),
  };
}

export function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

export const snapshot = (roleId = 7, activity = "上次确认的生活状态") => ({ role_id: roleId, current_activity: activity, current_activity_until: null });
