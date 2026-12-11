import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../../../../app/features/memory/useLocatedMemory.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

function harness(scope = { session: "account-1", world: "world-1", target: 42 }) {
  const reads = [];
  let value = null, effect, stateIndex = 0;
  const dependencies = {
    react: { useState: () => stateIndex++ === 0 ? [value, next => { value = next; }] : [0, () => {}], useEffect: fn => { effect = fn; } },
    'react-router': { useSearchParams: () => [new URLSearchParams({ role_id: '7', memory_id: String(scope.target) })] },
    '~/stores/authStore': { useAuthStore: fn => fn() },
    '~/stores/memoryStore': { currentMemoryScopeKey: () => scope.world },
    '~/lib/account-scope': { selectCurrentAuthSessionId: () => scope.session },
    '~/lib/api/core': { request: (url, options) => new Promise((resolve, reject) => reads.push({ url, options, resolve, reject })) },
    '~/lib/api-error': { errorUserMessage: (_, text) => text },
  };
  const exports = {};
  new Function('require', 'exports', compiled)(name => { assert.ok(name in dependencies, name); return dependencies[name]; }, exports);
  return { reads, render: role => { stateIndex = 0; return exports.useLocatedMemory(role, '/api'); }, start: () => effect(), value: () => value };
}

test('targeted lookup waits for the matching available role and carries account scope', async () => {
  const h = harness();
  assert.equal(h.render(8).loading, false); h.start();
  assert.equal(h.render(0).requested, false); h.start();
  assert.deepEqual(h.reads, []);
  h.render(7); const clean = h.start(); await Promise.resolve();
  assert.equal(h.reads[0].url, '/memory/entry/42/location?role_id=7');
  assert.equal(h.reads[0].options.expectedSessionId, 'account-1');
  h.reads[0].resolve({ record: { id: 42, presentation: { view: 'history' } }, diary_date: null });
  await Promise.resolve();
  assert.equal(h.render(8).record, null);
  assert.equal(h.render(0).record, null);
  assert.equal(h.render(7).record.id, 42);
  clean();
});

test('a previous location error disappears with the deleted role even when its link remains', async () => {
  const h = harness(); h.render(7); const clean = h.start();
  h.reads[0].reject(new Error('role no longer exists')); await Promise.resolve();
  assert.ok(h.render(7).error);
  clean();
  const deleted = h.render(0); h.start();
  assert.equal(deleted.error, '');
  assert.equal(deleted.loading, false);
  assert.equal(h.reads.length, 1);
});

test('leaving the target prevents a late location result from being displayed', async () => {
  const h = harness(); h.render(7); const clean = h.start(); clean();
  h.reads[0].resolve({ record: { id: 42 }, diary_date: null }); await Promise.resolve();
  assert.equal(h.value(), null);
  assert.equal(h.reads[0].options.signal.aborted, true);
});

test('switching session, world, or target isolates both completion orders and failure results', async () => {
  for (const field of ['session', 'world', 'target']) {
    for (const oldFirst of [false, true]) {
      for (const oldFails of [false, true]) {
        for (const newFails of [false, true]) {
          const scope = { session: 'one', world: 'world', target: 42 };
          const h = harness(scope);
          h.render(7);
          const leave = h.start();
          scope[field] = { session: 'two', world: 'other', target: 43 }[field];
          leave();
          assert.equal(h.render(7).record, null);
          h.start();
          const original = h.reads[0], current = h.reads[1];
          assert.ok(original.options.signal.aborted);
          for (const request of oldFirst ? [original, current] : [current, original]) {
            const isOld = request === original;
            if (isOld ? oldFails : newFails) request.reject(new Error('test read failed'));
            else request.resolve({ record: { id: isOld ? 42 : scope.target, body: isOld ? 'old' : 'current' }, diary_date: null });
            await Promise.resolve();
            const view = h.render(7);
            assert.notEqual(view.record?.body, 'old');
            if (oldFirst && isOld) {
              assert.equal(view.error, '');
              assert.equal(view.loading, true);
            }
          }
          const view = h.render(7);
          assert.equal(view.loading, false);
          assert.equal(Boolean(view.error), newFails);
          assert.equal(view.record?.body, newFails ? undefined : 'current');
        }
      }
    }
  }
});
