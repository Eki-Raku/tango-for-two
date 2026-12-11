import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { probePresentation } from '../app/features/settings/ModelProbe.tsx';
import * as catalogSync from '../app/features/settings/privateCatalogSync.ts';
import { gatewayAddress } from '../app/features/settings/gatewayAddress.ts';
import * as modelAccess from '../app/lib/api/access.ts';
import * as modelHierarchy from '../app/features/settings/modelHierarchy.ts';
import * as creditPricing from '../app/lib/credit-pricing.ts';
import * as usageFormat from '../app/lib/usage-format.ts';

test('模型探测耗时以秒显示时截断至两位并去掉尾随零', () => {
  const result = { status: 'success', error_code: null, message: '' };
  assert.deepEqual(probePresentation({ ...result, elapsed_ms: 1999 }), { tone: 'slow', label: '1.99 s' });
  assert.deepEqual(probePresentation({ ...result, elapsed_ms: 2000 }), { tone: 'slow', label: '2 s' });
});

// Execute the real component hooks and callbacks without a browser or a new renderer dependency.
function mount(sourceName, modules = {}, component = sourceName) {
  const state = [], effects = [];
  let cursor = 0, pending = [], stateDirty = false;
  const react = {
    createContext(fallback) { return { _defaultValue: fallback, Provider: "ContextProvider" }; },
    useContext(context) { return context._defaultValue; },
    useId() { const index = cursor++; return state[index] ??= `id-${index}`; },
    useRef(initial) { const index = cursor++; return state[index] ??= { current: initial }; },
    useCallback(fn, deps = []) {
      const index = cursor++;
      const prev = state[index];
      if (!prev || deps.some((item, i) => !Object.is(item, prev.deps[i]))) state[index] = { deps, value: fn };
      return state[index].value;
    },
    useMemo(factory, deps) {
      const index = cursor++;
      const prev = state[index];
      if (!prev || deps.some((item, i) => item !== prev.deps[i])) state[index] = { deps, value: factory() };
      return state[index].value;
    },
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], next => {
        const resolved = typeof next === 'function' ? next(state[index]) : next;
        if (!Object.is(resolved, state[index])) { state[index] = resolved; stateDirty = true; }
      }];
    },
    useEffect(action, deps) { const index = cursor++; const old = effects[index]; if (!old || deps.some((item, i) => item !== old.deps[i])) pending.push(() => { old?.cleanup?.(); effects[index] = { deps, cleanup: action() }; }); },
  };
  const jsx = (type, props) => ({ type, props });
  function loadTs(relPath, customModules = {}, privateExport) {
    const mod = { exports: {} };
    const source = readFileSync(new URL(relPath, import.meta.url), 'utf8');
    const code = ts.transpileModule(privateExport ? source + '\nexport { ' + privateExport + ' };' : source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    vm.runInNewContext(code, { exports: mod.exports, module: mod, AbortController, console, document: {}, window: new EventTarget(), require(name) {
      if (Object.hasOwn(customModules, name)) return customModules[name];
      if (name === 'react') return react;
      if (name === './privateCatalogSync') return catalogSync;
      if (name === './gatewayAddress') return { gatewayAddress };
      if (name === './SettingsDialog') return { SettingsDialog: 'ThemedDialog' };
      if (name === 'radix-ui') return { DropdownMenu: {} };
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'Fragment' };
      return new Proxy({}, { get: (_object, key) => key });
    } });
    return mod.exports;
  }
  const resolvedModules = typeof modules === 'function' ? modules(loadTs) : modules;
  if (sourceName === 'PersonalModelSettings') {
    Object.assign(resolvedModules, {
      '~/lib/api/access': { ...modelAccess, ...resolvedModules['~/lib/api/access'] },
      '~/lib/usage-format': usageFormat,
      '~/lib/credit-pricing': creditPricing,
      './modelHierarchy': modelHierarchy,
      './ModelTrackDeck': loadTs('../app/features/settings/ModelTrackDeck.tsx', {
        // The deck is controlled by its parent. Ignore DOM effects and animation
        // so mounting additional child tracks cannot shift the parent's hooks.
        react: {
          useState: initial => [initial, () => {}],
          useEffect() {},
          useId: () => 'track-id',
          useRef: current => ({ current }),
        },
        'framer-motion': { AnimatePresence: 'Fragment', motion: { div: 'div' }, useIsPresent: () => true },
      }),
      '~/features/settings/useSettingsApi': { useSettingsVisible: () => true, ...resolvedModules['./useSettingsApi'] },
    });
  }
  const components = loadTs(`../app/features/settings/${sourceName}.tsx`, resolvedModules, component === sourceName ? undefined : component);
  const renderElement = node => {
    if (Array.isArray(node)) return node.map(renderElement);
    if (!node || typeof node !== 'object') return node;
    if (typeof node.type === 'function') return renderElement(node.type(node.props));
    if (node.props && 'children' in node.props) {
      const children = Array.isArray(node.props.children) ? node.props.children.map(renderElement) : renderElement(node.props.children);
      return { ...node, props: { ...node.props, children } };
    }
    return node;
  };
  return {
    render(props) { cursor = 0; pending = []; const tree = components[component](props); pending.forEach(action => action()); return tree; },
    renderDeep(props) {
      let tree;
      for (let pass = 0; pass < 5; pass += 1) {
        cursor = 0; pending = []; stateDirty = false;
        tree = renderElement(components[component](props));
        const batch = pending; pending = []; batch.forEach(action => action());
        if (!stateDirty) break;
      }
      return tree;
    },
    close() { effects.forEach(effect => effect?.cleanup?.()); },
  };
}
function nodes(tree) { if (!tree || typeof tree !== 'object') return []; const children = tree.props?.children; return [tree, ...[children].flat(Infinity).flatMap(nodes)]; }
const textOf = node => nodes(node).flatMap(n => [n.props?.children].flat(Infinity)
  .filter(child => typeof child === 'string' || typeof child === 'number')).map(String);
const modelFee = (tree, label) => nodes(tree).find(node => node.type === 'T2Help' && node.props?.label === label);
function assertParentStatus(button, status) {
  assert.deepEqual(textOf(button), ['聊天', status]);
  assert.equal(nodes(button).find(node => node.props?.className === 'model-track-status-pill').props.id,
    button.props['aria-describedby']);
  assert.ok(nodes(button).some(node => node.type === 'ChevronRight' && node.props?.['aria-hidden'] === 'true'));
}
function defer() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
const flush = () => new Promise(resolve => setImmediate(resolve));
const ready = id => ({ connection_revision: 1, state: 'ready', models: [{ id, provider: 'fixture' }] });
const chatPricing = { mode: 'token', input_per_1m: '0.01', output_per_1m: '0.02' };
const chatPriceLabel = '输入 0.01 / 输出 0.02 Credits · 每 1M Tokens';

test('failed local catalog read ends loading and manual value can be saved by the actual purpose editor', async () => {
  const request = defer(), notices = [], saved = [];
  const purposes = ['chat', 'web_search', 'embedding'].map(value => ({ value, label: value }));
  const data = { purposes: ['chat'], connections: [{ id: 3, revision: 1, enabled: true, has_api_key: true, name: 'fixture' }], routes: [], group: { name: 'group' }, platform_package: { name: 'package', routes: [] } };
  const resource = { data, verified: true, reload() {} };
  const api = { busy: false, notify: (...args) => notices.push(args), call: (path, method, body) => { if (method === 'PUT') { saved.push(body); return Promise.resolve({}); } return request.promise; }, change: action => action() };
  const editor = mount('PersonalModelSettings', {
    '~/lib/api/access': { MODEL_PURPOSES: purposes },
    '~/hooks/useAppConfig': { useAppConfig: () => ({ backendPath: 'https://fixture.invalid' }) },
    '~/stores/authStore': { useAuthStore: () => 'fixture-account' },
    '@tauri-apps/api/core': { isTauri: () => false },
    './localPersonalSettings': { localPersonalSettingsEnabled: () => false },
    './useSettingsApi': { useSettingsResource: () => resource, useSettingsPending() {} },
  }, 'ScopedPersonalModelSettings');
  const props = { api, panel: 'connections' };
  let tree = editor.render(props);
  nodes(tree).find(node => node.props?.['aria-label'] === '为fixture分配用途').props.onClick();
  tree = editor.render(props);
  const picker = mount('PrivateModelPicker');
  let pickerProps = nodes(tree).find(node => node.type === 'PrivateModelPicker').props;
  picker.render(pickerProps);
  request.reject(Error('read failed')); await flush();
  let pickerTree = picker.render(pickerProps);
  const field = nodes(pickerTree).find(node => node.type === 'T2Combobox');
  assert.equal(nodes(pickerTree).find(node => node.props?.role === 'status').props.children, '目录未更新，可继续手填');
  assert.equal(notices.length, 1);
  assert.equal(field.props.disabled, false);
  assert.equal(field.props.allowCustom, true);
  field.props.onValueChange('manual-outside-catalog');
  tree = editor.render(props);
  const dialog = nodes(tree).find(node => node.type === 'ThemedDialog' && node.props.confirmLabel === '保存用途配置');
  assert.equal(dialog.props.confirmDisabled, false);
  resource.verified = false;
  const unverified = nodes(editor.render(props)).find(node => node.type === 'ThemedDialog' && node.props.confirmLabel === '保存用途配置');
  assert.equal(unverified.props.confirmDisabled, true, 'an unverified account route cannot be saved even with a manual model');
  resource.verified = true;
  await dialog.props.onConfirm();
  assert.equal(saved[0].routes.find(route => route.purpose === 'chat').model_name, 'manual-outside-catalog');
  picker.close(); editor.close();
});

test('native retrieval settings hydrate, save all three modes, and gate a role rebuild', async () => {
  const calls = [];
  const resource = {
    data: { connections: [], purposes: ['chat', 'memory', 'diary'], route_parents: { diary: 'chat' }, routes: [], memory_retrieval_mode: 'hybrid' },
    verified: true, reload() {}, setData(update) { this.data = update(this.data); },
  };
  const editor = mount('PersonalModelSettings', {
    '~/lib/api/access': { MODEL_PURPOSES: [] },
    '~/hooks/useAppConfig': { useAppConfig: () => ({ backendPath: 'https://fixture.invalid', roleId: 7 }) },
    '~/stores/authStore': { useAuthStore: () => 'fixture-account' },
    './localPersonalSettings': { localPersonalSettingsEnabled: () => true },
    './useSettingsApi': { useSettingsResource: () => resource },
  }, 'ScopedPersonalModelSettings');
  const props = { panel: 'personal', api: {
    busy: false,
    change: action => action(),
    async call(path, method, body) {
      calls.push({ path, method, body: body && JSON.parse(JSON.stringify(body)) });
      return method === 'PUT' ? { mode: body.mode } : { status: 'queued' };
    },
  } };
  const controls = () => {
    const fields = nodes(editor.render(props));
    return {
      help: fields.find(node => node.type === 'T2Help'),
      rebuild: fields.find(node => node.props?.children === '重建当前角色索引')?.props,
      save: fields.find(node => node.props?.children === '保存检索方式').props,
      select: fields.find(node => node.props?.['aria-label'] === '记忆检索').props,
    };
  };
  const initial = controls();
  assert.equal(initial.help.props.label, '查看记忆检索方式说明');
  assert.deepEqual(Array.from(initial.select.options, option => option.value), ['hybrid', 'full_text', 'semantic']);
  assert.equal(initial.select.value, 'hybrid');
  assert.equal(initial.save.disabled, true);

  for (const mode of ['full_text', 'semantic', 'hybrid']) {
    controls().select.onValueChange(mode);
    const changed = controls();
    assert.equal(changed.save.disabled, false);
    changed.save.onClick();
    await flush();
    const saved = controls();
    assert.equal(saved.select.value, mode);
    assert.equal(saved.save.disabled, true);
    assert.equal(Boolean(saved.rebuild), mode !== 'full_text');
  }
  controls().rebuild.onClick();
  await flush();
  assert.deepEqual(calls, [
    ...['full_text', 'semantic', 'hybrid'].map(mode => ({
      path: '/my/models/memory-retrieval', method: 'PUT', body: { mode },
    })),
    { path: '/my/models/memory-index/7/rebuild', method: 'POST', body: undefined },
  ]);
  editor.close();
});

test('late rejected read for the old connection cannot replace or notify over the new directory', async () => {
  const a = defer(), b = defer(), notices = [], requests = [];
  const api = { call(path, _method, _body, signal) { requests.push({ path, signal }); return path.includes('/1/') ? a.promise : b.promise; }, notify: message => notices.push(message) };
  const picker = mount('PrivateModelPicker');
  let props = { api, connectionId: 1, revision: 1, value: '', onChange() {}, id: 'model' };
  picker.render(props);
  props = { ...props, connectionId: 2 };
  let tree = picker.render(props);
  assert.equal(nodes(tree).find(node => node.type === 'T2Combobox').props.options.length, 0);
  assert.equal(requests[0].signal.aborted, true);
  b.resolve(ready('beta')); await flush();
  a.reject(Error('old read failed')); await flush();
  tree = picker.render(props);
  assert.deepEqual(Array.from(nodes(tree).find(node => node.type === 'T2Combobox').props.options, item => item.value), ['beta']);
  assert.deepEqual(notices, []);
  picker.close();
});

test('late successful read for the old connection cannot expose its models after a switch', async () => {
  const a = defer(), b = defer();
  const api = { call: path => path.includes('/1/') ? a.promise : b.promise, notify() {} };
  const picker = mount('PrivateModelPicker');
  const props = { api, connectionId: 1, revision: 1, value: '', onChange() {}, id: 'model' };
  picker.render(props); picker.render({ ...props, connectionId: 2 });
  b.resolve(ready('beta')); await flush(); a.resolve(ready('alpha')); await flush();
  const tree = picker.render({ ...props, connectionId: 2 });
  assert.deepEqual(Array.from(nodes(tree).find(node => node.type === 'T2Combobox').props.options, item => item.value), ['beta']);
  picker.close();
});

test('saving a personal connection does not synchronize its catalog or run a model test', async () => {
  const calls = [], saved = [];
  const value = { id: 3, revision: 1, name: 'fixture', base_url: 'https://relay.example/v1', enabled: true, has_api_key: true };
  const api = {
    busy: false,
    call: async (path, method, body) => {
      calls.push({ path, method, body: JSON.parse(JSON.stringify(body)) });
      return { ...value, revision: 2 };
    },
    change: action => action(),
  };
  const editor = mount('PersonalModelSettings', {}, 'ConnectionEditor');
  const dialog = editor.render({ api, value, onClose() {}, onSaved: result => saved.push(result) });
  assert.equal(dialog.props.confirmDisabled, false);
  dialog.props.onConfirm();
  await flush();
  assert.deepEqual(calls, [{
    path: '/my/models/connections/3', method: 'PATCH',
    body: { name: 'fixture', base_url: 'https://relay.example/v1', enabled: true },
  }]);
  assert.equal(saved[0].revision, 2);
  editor.close();
});

test('kept-alive settings editors only open their dialog portal while visible', () => {
  let visible = true;
  let pending = false;
  const editor = mount('SettingsDialog', { './useSettingsApi': { useSettingsVisible: () => visible, useSettingsPending: value => { pending = value; } } });
  const close = () => assert.fail('hiding a settings module must not discard its draft');
  const props = { open: true, title: '编辑连接', onClose: close };
  assert.equal(editor.render(props).props.open, true);
  assert.equal(pending, false);
  visible = false;
  assert.equal(editor.render(props).props.open, false);
  visible = true;
  assert.equal(editor.render(props).props.open, true);
  editor.close();
});

test('settings editor confirms only modified drafts and preserves the requested close or back action', () => {
  let visible = true;
  const actions = [];
  let pending = false;
  const mods = { './useSettingsApi': { useSettingsVisible: () => visible, useSettingsPending: value => { pending = value; } } };
  const editor = mount('SettingsDialog', loadTs => {
    const unsavedCtx = loadTs('../app/components/transition/unsavedChangesContext.ts', mods);
    const themedDialog = loadTs('../app/components/ui/themed-dialog.tsx', {
      ...mods,
      '~/components/transition/unsavedChangesContext': unsavedCtx,
      './dialog': { Dialog: 'Dialog', DialogContent: 'DialogContent', DialogTitle: 'DialogTitle', DialogDescription: 'DialogDescription' },
      './t2-button': { T2Button: 'T2Button' },
    });
    return {
      ...mods,
      '~/components/ui/themed-dialog': themedDialog,
    };
  });
  const props = {
    open: true, title: '编辑连接', confirmLabel: '保存', onConfirm: () => actions.push('save'), onClose: () => actions.push('close'), onCancel: () => actions.push('back'),
  };
  const discardButton = tree => nodes(tree).find(node => node.type === 'T2Button' && node.props?.children === '放弃修改');
  const keepEditingButton = tree => nodes(tree).find(node => node.type === 'T2Button' && node.props?.children === '继续编辑');
  const closeButton = tree => nodes(tree).find(node => node.type === 'T2Button' && node.props?.['aria-label'] === '关闭弹窗');

  let tree = editor.renderDeep(props);
  assert.equal(pending, false);
  closeButton(tree).props.onClick();
  assert.deepEqual(actions, ['close']);
  assert.equal(discardButton(editor.renderDeep(props)), undefined);

  const modified = { ...props, dirty: true };
  tree = editor.renderDeep(modified);
  assert.equal(pending, true);
  closeButton(tree).props.onClick();
  tree = editor.renderDeep(modified);
  assert.ok(discardButton(tree));
  assert.ok(keepEditingButton(tree));
  assert.deepEqual(actions, ['close']);
  keepEditingButton(tree).props.onClick();
  assert.equal(discardButton(editor.renderDeep(modified)), undefined);
  assert.deepEqual(actions, ['close']);

  tree = editor.renderDeep({ ...modified, children: requestCancel => ({ type: 'button', props: { 'data-cancel': true, onClick: requestCancel } }) });
  nodes(tree).find(node => node.props?.['data-cancel']).props.onClick();
  discardButton(editor.renderDeep(modified)).props.onClick();
  assert.deepEqual(actions, ['close', 'back']);

  closeButton(editor.renderDeep(modified)).props.onClick();
  assert.ok(discardButton(editor.renderDeep(modified)));
  visible = false;
  editor.renderDeep(modified);
  visible = true;
  assert.equal(discardButton(editor.renderDeep(modified)), undefined);
  assert.deepEqual(actions, ['close', 'back']);
  editor.close();
});

test('personal model settings show synced platform package models, inherited slots, and platform catalog dialog', () => {
  const api = { busy: false, notify() {}, call: async () => ({}), change: action => action() };
  const resource = {
    data: {
      purposes: ['chat', 'diary', 'memory', 'image'],
      route_parents: { diary: 'chat' },
      routes: [],
      connections: [],
      group: { name: '旗舰版' },
      platform_package: {
        id: 8,
        name: '旗舰模型包',
        revision_id: 15,
        routes: [
          { purpose: 'chat', model_name: 'gemini-4-argon', thinking: true, web_search_adapter: '', pricing: chatPricing },
          { purpose: 'memory', model_name: 'gemini-3.8-flash', thinking: false, web_search_adapter: '' },
        ],
      },
    },
    verified: true,
    reload() {},
  };
  let openedConnections = 0;
  const editor = mount('PersonalModelSettings', {
    '~/lib/api/access': {
      SEARCH_ADAPTERS: [{ value: '', label: '未配置' }],
    },
    '~/hooks/useAppConfig': { useAppConfig: () => ({ backendPath: 'https://fixture.invalid', roleId: 0 }) },
    '~/stores/authStore': { useAuthStore: () => 'fixture-account' },
    '@tauri-apps/api/core': { invoke: async () => ({}) },
    './localPersonalSettings': { localPersonalSettingsEnabled: () => true },
    './useSettingsApi': { useSettingsResource: () => resource, useSettingsPending() {} },
  }, 'ScopedPersonalModelSettings');

  const props = { api, panel: 'personal', onOpenConnections: () => { openedConnections += 1; } };
  let tree = editor.renderDeep(props);

  // Collapsed by default until parent group is expanded
  assert.equal(nodes(tree).find(n => n.type === 'button' && n.props?.['aria-label'] === '配置日记'), undefined);
  nodes(tree).find(n => n.type === 'button' && n.props?.['aria-label'] === '展开聊天子用途').props.onClick();
  tree = editor.renderDeep(props);

  const chatRow = nodes(tree).find(n => n.type === 'button' && n.props?.['aria-label'] === '配置聊天');
  const diaryRow = nodes(tree).find(n => n.type === 'button' && n.props?.['aria-label'] === '配置日记');
  const imageRow = nodes(tree).find(n => n.type === 'button' && n.props?.['aria-label'] === '配置图像生成');
  assertParentStatus(chatRow, '跟随平台');
  assert.ok(textOf(diaryRow).includes('gemini-4-argon'));
  assert.equal(textOf(diaryRow).includes(chatPriceLabel), false);
  const diaryFee = modelFee(tree, '查看日记模型费用');
  assert.ok(textOf(diaryFee).includes(chatPriceLabel));
  assert.doesNotMatch(textOf(diaryFee).join(' '), /1 Credit = \$1/);
  assert.equal(modelFee(diaryRow, '查看日记模型费用'), undefined);
  assert.equal(modelFee(tree, '查看聊天模型费用'), undefined);
  assert.ok(textOf(imageRow).includes('当前套餐未包含'));

  const viewBtn = nodes(tree).find(n => n.props?.children === '查看平台模型');
  assert.ok(viewBtn);
  viewBtn.props.onClick();
  tree = editor.renderDeep(props);
  const catalogDialog = nodes(tree).find(n => n.type === 'ThemedDialog' && n.props?.title === '当前平台模型');
  assert.ok(catalogDialog);
  assert.ok(textOf(catalogDialog).includes('gemini-4-argon'));
  assert.ok(textOf(catalogDialog).includes('gemini-3.8-flash'));
  assert.ok(textOf(modelFee(catalogDialog, '查看聊天模型费用')).includes(chatPriceLabel));

  const goConnections = nodes(catalogDialog.props.secondaryAction).find(n => n.props?.children === '去管理我的连接');
  assert.ok(goConnections);
  goConnections.props.onClick();
  assert.equal(openedConnections, 1);

  // Offline / unsynced empty platform_package.routes must never show "未配置" for platform slots
  resource.data = {
    purposes: ['chat', 'diary'],
    route_parents: { diary: 'chat' },
    routes: [],
    connections: [],
    group: { name: '本机模式' },
    platform_package: { id: 0, name: '平台套餐', revision_id: 0, routes: [] },
  };
  tree = editor.renderDeep(props);
  const offlineChatRow = nodes(tree).find(n => n.type === 'button' && n.props?.['aria-label'] === '配置聊天');
  assertParentStatus(offlineChatRow, '跟随平台');
  const offlineDiary = nodes(tree).find(n => n.type === 'button' && n.props?.['aria-label'] === '配置日记');
  assert.ok(textOf(offlineDiary).includes('由平台提供'));
  assert.ok(textOf(modelFee(tree, '查看日记模型费用')).includes('暂未同步单价'));
  editor.close();
});

test('personal model settings preserve individual platform purposes and apply native fallback and cascade rules', async () => {
  const writes = [];
  const api = {
    busy: false,
    notify() {},
    async call(path, method, body) {
      assert.equal(path, '/my/models/routes');
      assert.equal(method, 'PUT');
      writes.push(body.routes);
      return {};
    },
    change: action => action(),
  };
  const visionPrice = { mode: 'request', unit_rate: '7' };
  const memoryPricing = { mode: 'token', input_per_1m: '1000000', output_per_1m: '2000000' };
  const resource = {
    loading: false,
    error: '',
    data: {
      purposes: modelAccess.MODEL_PURPOSES.map(({ value }) => value),
      readonly_purposes: modelAccess.READONLY_PLATFORM_PURPOSES,
      routes: [],
      connections: [{ id: 11, revision: 1, enabled: true, has_api_key: true, name: '主供应商', protocol: 'openai', base_url: 'https://example.com/v1' }],
      group: { name: '标准版', credits_per_cycle: '70' },
      platform_package_sync_status: 'cached',
      platform_package: {
        id: 5,
        name: '标准模型包',
        revision_id: 9,
        routes: [
          { purpose: 'chat', model_name: 'chat-main', pricing: chatPricing },
          { purpose: 'memory', model_name: 'mem-model', pricing: memoryPricing },
          { purpose: 'vision', model_name: 'vision-pkg', pricing: visionPrice },
          { purpose: 'intent', model_name: 'intent-model' },
          { purpose: 'web_search', model_name: 'unused-search-model', web_search_adapter: 'search_api', pricing: chatPricing },
          { purpose: 'rerank', model_name: 'rank-model' },
          { purpose: 'embedding', model_name: 'vector-model' },
        ],
      },
    },
    verified: true,
    reload() {},
  };

  let local = true;
  const editor = mount('PersonalModelSettings', loadTs => ({
    '~/hooks/useAppConfig': { useAppConfig: () => ({ backendPath: 'https://fixture.invalid', roleId: 0 }) },
    '~/stores/authStore': { useAuthStore: () => 'fixture-account' },
    '@tauri-apps/api/core': { invoke: async () => ({}) },
    './localPersonalSettings': { localPersonalSettingsEnabled: () => local },
    './useSettingsApi': { useSettingsResource: () => resource, useSettingsPending() {} },
    './ModelRouteFields': loadTs('../app/features/settings/ModelRouteFields.tsx'),
  }), 'ScopedPersonalModelSettings');

  const props = { api, panel: 'personal' };
  const render = () => editor.renderDeep(props);
  const button = (tree, label) => nodes(tree).find(node => node.type === 'button' && node.props?.['aria-label'] === label);
  const dialog = () => nodes(render()).find(node => node.type === 'ThemedDialog' && node.props?.confirmLabel === '保存用途配置');
  const setSource = (value) => nodes(dialog()).find(node => node.type === 'T2Segment').props.onValueChange(value);

  let tree = render();
  assertParentStatus(button(tree, '配置聊天'), '跟随平台');
  assert.equal(button(tree, '配置视觉'), undefined);
  button(tree, '展开聊天子用途').props.onClick();
  button(tree, '展开记忆子用途').props.onClick();
  tree = render();
  assert.ok(textOf(button(tree, '配置视觉')).includes('vision-pkg'));
  assert.ok(textOf(modelFee(tree, '查看视觉模型费用')).includes('每次 7 Credits'));
  assert.ok(textOf(button(tree, '配置深度回顾')).includes('mem-model'));
  assert.ok(textOf(button(tree, '配置意图识别')).includes('intent-model'));
  button(tree, '配置深度回顾').props.onClick();
  const memoryTrigger = nodes(dialog()).find(node => node.type === 'CreditRulesTrigger');
  assert.equal(memoryTrigger.props.route.purpose, 'deep_recall');
  assert.equal(memoryTrigger.props.route.pricing, memoryPricing);
  dialog().props.onClose();

  for (const native of [true, false]) {
    local = native;
    tree = render();
    const readonly = nodes(tree).find(node => node.props?.['aria-label'] === '平台内置模型');
    assert.equal(nodes(readonly).filter(node => node.props?.['data-readonly'] === 'true').length, 3);
    for (const label of ['搜索引擎 API', 'rank-model', 'vector-model']) {
      assert.ok(textOf(readonly).includes(label), label);
    }
    for (const label of ['网页搜索', '重排', '向量']) {
      const fee = modelFee(readonly, `查看${label}模型费用`);
      assert.ok(fee);
      assert.doesNotMatch(textOf(fee).join(' '), /1 Credit = \$1/);
    }
    assert.equal(nodes(readonly).some(node => node.type === 'button'), false);
    assert.equal(nodes(readonly).some(node => node.type === 'CreditRulesTrigger'), false);
  }
  local = true;

  resource.loading = true;
  assert.ok(nodes(render()).find(node => node.props?.children === '刷新中…' && node.props?.disabled));
  resource.loading = false;

  const parent = { purpose: 'chat', source: 'custom', connection_id: 11, model_name: 'custom-chat', thinking: false };
  resource.data.routes = [parent];
  button(render(), '配置日记').props.onClick();
  assert.ok(textOf(dialog()).includes('custom-chat'));
  assert.match(textOf(dialog()).join(' '), /主供应商/);
  setSource('custom');
  assert.equal(textOf(dialog()).includes('异常时使用平台模型'), false);
  dialog().props.onClose();

  button(render(), '配置视觉').props.onClick();
  setSource('custom');
  assert.ok(textOf(dialog()).includes('异常时使用平台模型'));
  nodes(dialog()).find(node => node.props?.id === 'personal-vision-fallback').props.onCheckedChange(true);
  const fallback = nodes(dialog()).find(node => node.props?.label === '查看备用平台模型 Credit 计算方式');
  assert.equal(fallback.props.route.purpose, 'vision');
  assert.equal(fallback.props.route.model_name, 'vision-pkg');
  assert.equal(fallback.props.route.pricing, visionPrice);
  dialog().props.onClose();

  resource.data.routes = [
    { purpose: 'chat', source: 'platform' },
    { ...parent, purpose: 'vision', fallback_to_platform: true },
  ];
  tree = render();
  assertParentStatus(button(tree, '配置聊天'), '自定义');
  assert.ok(textOf(modelFee(tree, '查看视觉模型费用')).includes('不扣平台 Credits · 备用转平台时按平台单价计费'));
  button(tree, '配置聊天').props.onClick();
  assert.match(textOf(dialog()).join(''), /重置已单独指定的 1 项子用途（视觉）/);
  assert.equal(nodes(dialog()).find(node => node.type === 'T2Segment').props.value, 'platform');
  assert.equal(dialog().props.confirmDisabled, false);
  dialog().props.onConfirm();
  await flush();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].length, 12);
  assert.equal(writes[0].find(route => route.purpose === 'chat').source, 'platform');
  assert.equal(writes[0].find(route => route.purpose === 'vision').source, 'inherit');
  assert.ok(writes[0].some(route => route.purpose === 'intent'));
  assert.ok(writes[0].every(route => !modelAccess.READONLY_PLATFORM_PURPOSES.includes(route.purpose)));
  resource.data.routes = writes[0];
  assertParentStatus(button(render(), '配置聊天'), '跟随平台');

  for (const [id, revision_id] of [[0, 0], [5, 19]]) {
    resource.data = {
      ...resource.data,
      routes: [],
      platform_package_sync_status: 'fresh',
      platform_package: { id, revision_id, name: '空路由包', routes: [] },
    };
    assertParentStatus(button(render(), '配置聊天'), '跟随平台');
    assert.ok(textOf(button(render(), '配置视觉')).includes('当前套餐未包含'));
  }
  nodes(render()).find(node => node.props?.children === '查看平台模型').props.onClick();
  const catalog = nodes(render()).find(node => node.type === 'ThemedDialog' && node.props?.title === '当前平台模型');
  assert.match(textOf(catalog).join(' '), /当前套餐暂未配置平台模型/);
  editor.close();
});
