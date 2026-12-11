import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as React from "react";
import * as jsx from "react/jsx-runtime";

function loadModule(path, dependencies, suffix = "") {
  const source = readFileSync(new URL(path, import.meta.url), "utf8") + suffix;
  const compiled = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const exports = {};
  new Function("require", "exports", compiled)(name => {
    assert.ok(name in dependencies, `unexpected dependency ${name}`);
    return dependencies[name];
  }, exports);
  return exports;
}

test("the actual API asks the server for a type, preserving session scope and the default URL", async () => {
  const requests = [];
  const { taskCenterApi } = loadModule("../../../../app/lib/api/tasks.ts", {
    "./core": { request: async (url, options) => { requests.push({ url, options }); return { tasks: [] }; } },
  });
  const scope = { expectedSessionId: "synthetic-session", signal: new AbortController().signal };
  for (const type of [undefined, "avatar", "embedding"]) await taskCenterApi.fetchReport(scope, "https://synthetic.invalid", type);
  assert.deepEqual(requests.map(item => item.url), ["/tasks", "/tasks?task_type=avatar", "/tasks?task_type=embedding"]);
  for (const { options } of requests) {
    assert.equal(options.method, "GET");
    assert.equal(options.expectedSessionId, scope.expectedSessionId);
    assert.equal(options.signal, scope.signal);
  }
});

function hooks() {
  let cursor = 0;
  const values = [], effects = [];
  return {
    react: { ...React,
      useState(initial) {
        const index = cursor++;
        if (!(index in values)) values[index] = initial;
        return [values[index], value => { values[index] = typeof value === "function" ? value(values[index]) : value; }];
      },
      useRef(initial) {
        const index = cursor++;
        values[index] ??= { current: initial };
        return values[index];
      },
      useCallback: callback => callback,
      useEffect: effect => { effects.push(effect); },
    },
    render(component, props) { cursor = 0; effects.length = 0; return component(props); },
    start() { return effects.map(effect => effect()).filter(value => typeof value === "function"); },
    values,
  };
}

function fixture({ local = false } = {}) {
  const root = hooks(), scoped = hooks(), requests = [], recoveries = [], rememberedTasks = [];
  let current = root;
  const scopeState = { sessionKey: "synthetic-session-key" };
  const authState = { user: { user_id: "synthetic-owner", display_timezone: "Asia/Shanghai" } };
  const primitive = name => Object.assign(() => null, { displayName: name });
  const dependencies = {
    react: new Proxy({}, { get: (_, name) => current.react[name] }),
    "react/jsx-runtime": jsx,
    "~/features/access/AccessProvider": { useAccess: () => ({ can: () => true, canVisit: () => true }) },
    "~/components/transition/SceneCut": { useSceneNavigate: () => () => {}, SceneReady: primitive("SceneReady"), SceneLink: primitive("Link") },
    "lucide-react": Object.fromEntries(["ChevronLeft", "ChevronRight", "ListFilter", "ArrowLeft", "BrainCircuit", "CircleCheckBig", "CircleX", "Clock3", "ImageIcon", "HeartHandshake", "LoaderCircle", "MessageCircleWarning", "RefreshCw", "Sparkles"].map(name => [name, primitive(name)])),
    "react-router": { Link: primitive("Link"), useNavigate: () => () => {} },
    "~/stores/roleStore": { useRoleStore: { getState: () => ({ activateRole: async () => {} }) } },
    "~/components/loading/PageShell": { PageShell: primitive("PageShell") },
    "./Tasks.css": {},
    "./TaskMemoryDetails": { TaskMemoryDetails: primitive("TaskMemoryDetails") },
    "~/components/ui/t2-context-panel": { T2ContextPanel: primitive("T2ContextPanel") },
    "~/components/ui/page-header": { PageHeader: primitive("PageHeader") },
    "~/components/ui/badge": { Badge: primitive("Badge") },
    "~/components/ui/t2-button": { T2Button: primitive("T2Button") },
    "~/components/ui/t2-select": { T2Select: primitive("T2Select") },
    "~/components/ui/t2-toast": { T2Toast: primitive("T2Toast") },
    "~/hooks/useT2Notice": { useT2Notice: () => ({ notice: {}, showNotice() {}, showError() {}, clearNotice() {} }) },
    "~/features/tasks/taskCenterDomain": { formatTaskTime: () => "合成时间", taskActionLabel: () => "查看详情", taskRefreshDelay: () => null, taskStatusLabel: () => "已完成" },
    "~/hooks/useAvatarGenerationTasks": { rememberStartedAvatarTask: taskId => rememberedTasks.push(taskId) },
    "~/hooks/useAppConfig": { useAppConfig: () => ({ backendPath: "https://synthetic.invalid" }) },
    "~/lib/api/tasks": { taskCenterApi: {
      fetchReport: (options, path, type) => new Promise((resolve, reject) => requests.push({ options, path, type, resolve, reject })),
      retryAvatar: (taskId, options, path) => new Promise(resolve => recoveries.push({ taskId, options, path, resolve })),
    } },
    "~/lib/api/account-data": {
      accountDataApi: {
        cancel: () => assert.fail("non-account task tests must not cancel an account data task"),
        retry: () => assert.fail("non-account task tests must not retry an account data task"),
      },
      downloadAccountExport: () => assert.fail("non-account task tests must not download an account export"),
    },
    "~/lib/api-error": { errorUserMessage: (_, message) => message, errorDiagnosticDetail: () => "" },
    "~/lib/error-details-preference": { formatDiagnosticDetail: () => "", useShowErrorDetails: () => [false, () => {}] },
    "~/lib/api/transport": { localGameReadsEnabled: () => local },
    "~/lib/avatar-task-errors": { avatarTaskErrorMessage: () => "图片处理失败" },
    "~/lib/usage-format": { creditNumber: value => String(value), isZeroCredit: value => Number(value) === 0 },
    "~/lib/account-scope": { createAccountSessionKey: () => scopeState.sessionKey, selectCurrentAuthSessionId: () => "synthetic-session" },
    "~/lib/utils": { cn: (...parts) => parts.filter(Boolean).join(" ") },
    "~/stores/authStore": { useAuthStore: Object.assign(selector => selector(authState), { getState: () => authState }) },
  };
  const module = loadModule("../../../../app/pages/Tasks/Tasks.tsx", dependencies, "\nexport { ScopedTasksPage, TaskCard };\n");
  const renderRoot = () => { current = root; return root.render(module.default); };
  const renderScoped = props => { current = scoped; return scoped.render(module.ScopedTasksPage, props); };
  return { root, scoped, requests, recoveries, rememberedTasks, renderRoot, renderScoped, scopeState, TaskCard: module.TaskCard };
}

function descendants(node) {
  if (Array.isArray(node)) return node.flatMap(descendants);
  if (!React.isValidElement(node)) return [];
  return [node, ...descendants(node.props.children)];
}

test("the native task selector includes device and cloud lanes and requests the selected type", () => {
  const f = fixture({ local: true });
  const all = f.renderRoot();
  const filter = descendants(f.renderScoped(all.props)).find(item => item.type.displayName === "T2Select");
  assert.deepEqual(filter.props.options.map(option => option.value), [
    "all", "workshop", "avatar", "embedding", "relationship", "chat_reply",
    "schedule", "life", "diary", "contact", "export_data", "delete_account",
  ]);
  filter.props.onValueChange("workshop");
  f.renderScoped(f.renderRoot().props);
  const cleanup = f.scoped.start();
  assert.equal(f.requests[0].type, "workshop");
  assert.equal(f.requests[0].options.expectedSessionId, "synthetic-session");
  cleanup.forEach(dispose => dispose());
});

test("changing type remounts the scoped page; an aborted late response cannot replace its report", async () => {
  const f = fixture();
  const all = f.renderRoot();
  f.renderScoped(all.props);
  const cleanup = f.scoped.start();
  assert.equal(f.requests[0].type, "all");
  all.props.onTaskTypeChange("avatar");
  const avatar = f.renderRoot();
  assert.notEqual(avatar.key, all.key);
  assert.equal(avatar.props.sessionKey, all.props.sessionKey);
  cleanup.forEach(dispose => dispose());
  assert.equal(f.requests[0].options.signal.aborted, true);
  f.requests[0].resolve({ tasks: [{ task_id: "late-memory" }], active_count: 1 });
  await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(f.scoped.values[0].tasks, []);
  const fresh = fixture();
  const props = { ...fresh.renderRoot().props, taskType: "avatar" };
  fresh.renderScoped(props);
  const end = fresh.scoped.start();
  fresh.requests[0].resolve({ tasks: [], active_count: 0, failed_count: 0, has_more: false });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(fresh.requests[0].type, "avatar");
  assert.equal(fresh.scoped.values[1], false);
  end.forEach(dispose => dispose());
});

test("failure restores refresh controls and the type selector; empty copy is scoped to its type", async () => {
  const f = fixture();
  const props = { ...f.renderRoot().props, taskType: "avatar" };
  let tree = f.renderScoped(props);
  const cleanup = f.scoped.start();
  f.requests[0].reject(new Error("synthetic unavailable"));
  await Promise.resolve(); await Promise.resolve();
  tree = f.renderScoped(props);
  const elements = descendants(tree);
  const filter = elements.find(item => item.type.displayName === "T2Select");
  assert.equal(filter.props["aria-label"], "任务类型");
  assert.equal(filter.props.disabled, false);
  assert.equal(filter.props.value, "avatar");
  assert.equal(filter.props.options.length, 6);
  assert.equal(f.scoped.values[1], false);
  assert.equal(f.scoped.values[2], false);
  assert.equal(f.scoped.values[3], "任务状态暂时无法读取");
  assert.ok(elements.some(item => item.type === "h2" && item.props.children === "任务列表尚未读取"));
  assert.ok(!elements.some(item => item.type === "h2" && item.props.children === "该类型暂时没有任务"));
  cleanup.forEach(dispose => dispose());
});

test("a pending recovery disables type switching until the mutation and status read finish", async () => {
  const f = fixture();
  const props = { ...f.renderRoot().props, taskType: "avatar" };
  f.renderScoped(props);
  const cleanup = f.scoped.start();
  f.requests[0].resolve({ tasks: [{ task_id: "synthetic-avatar", task_type: "avatar", can_retry: true }], active_count: 0, failed_count: 1, has_more: false });
  await Promise.resolve(); await Promise.resolve();
  const row = descendants(f.renderScoped(props)).find(item => item.type.name === "TaskCard");
  row.props.onRecover();
  const selected = () => descendants(f.renderScoped(props)).find(item => item.type.displayName === "T2Select");
  assert.equal(selected().props.disabled, true);
  assert.equal(f.recoveries.length, 1);
  assert.equal(f.recoveries[0].taskId, "synthetic-avatar");
  assert.equal(f.recoveries[0].options.expectedSessionId, "synthetic-session");
  assert.equal(f.recoveries[0].path, "https://synthetic.invalid");
  assert.deepEqual(f.rememberedTasks, []);
  f.recoveries[0].resolve({ task_id: "synthetic-retried-avatar" });
  await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(f.rememberedTasks, ["synthetic-retried-avatar"]);
  assert.equal(f.requests[1].type, "avatar");
  assert.equal(selected().props.disabled, true);
  f.requests[1].resolve({ tasks: [], active_count: 0, failed_count: 0, has_more: false });
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(selected().props.disabled, false);
  assert.ok(descendants(f.renderScoped(props)).some(item => item.type === "h2" && item.props.children === "该类型暂时没有任务"));
  cleanup.forEach(dispose => dispose());
});


test("API sends a history cursor while preserving account request scope", async () => {
  const requests = [];
  const { taskCenterApi } = loadModule("../../../../app/lib/api/tasks.ts", {
    "./core": { request: async (url, options) => { requests.push({ url, options }); return {}; } },
  });
  const scope = { expectedSessionId: "synthetic-session" };
  await taskCenterApi.fetchReport(scope, "https://synthetic.invalid", "embedding", "synthetic.cursor+");
  assert.equal(requests[0].url, "/tasks?task_type=embedding&cursor=synthetic.cursor%2B");
  assert.equal(requests[0].options.expectedSessionId, scope.expectedSessionId);
});

test("history navigation remounts and aborts the old page; changing type returns to recent", async () => {
  const f = fixture();
  const recent = f.renderRoot();
  f.renderScoped(recent.props);
  const cleanup = f.scoped.start();
  f.requests[0].resolve({ tasks: [{ task_id: "one", task_type: "embedding" }], active_count: 0, failed_count: 0,
    has_more: true, next_cursor: "synthetic-next" });
  await Promise.resolve(); await Promise.resolve();
  const tree = f.renderScoped(recent.props);
  const next = descendants(tree).find(item => item.props["aria-label"] === "查看更早任务");
  assert.equal(next.props.disabled, false);
  next.props.onClick();
  const history = f.renderRoot();
  assert.equal(history.props.cursor, "synthetic-next");
  assert.notEqual(history.key, recent.key);
  cleanup.forEach(dispose => dispose());
  assert.equal(f.requests[0].options.signal.aborted, true);
  history.props.onTaskTypeChange("avatar");
  assert.equal(f.renderRoot().props.cursor, undefined);
});

test("history read failure retains a return-to-recent control; an empty scan can continue", async () => {
  const f = fixture();
  const props = { ...f.renderRoot().props, cursor: "synthetic-history" };
  f.renderScoped(props);
  const cleanup = f.scoped.start();
  assert.equal(f.requests[0].options.signal.aborted, false);
  f.requests[0].reject(new Error("synthetic unavailable"));
  await Promise.resolve(); await Promise.resolve();
  const elements = descendants(f.renderScoped(props));
  const back = elements.find(item => item.props.children === "返回最近任务");
  assert.equal(back.props.disabled, false);
  back.props.onClick();
  assert.equal(f.renderRoot().props.cursor, undefined);
  cleanup.forEach(dispose => dispose());
  const scan = fixture();
  scan.renderScoped(scan.renderRoot().props);
  const end = scan.scoped.start();
  scan.requests[0].resolve({ tasks: [], active_count: 0, failed_count: 0, has_more: true, next_cursor: "next-scan" });
  await Promise.resolve(); await Promise.resolve();
  const items = descendants(scan.renderScoped(scan.renderRoot().props));
  assert.ok(items.some(item => item.props.children === "这一批没有可显示的任务"));
  assert.ok(items.some(item => item.props["aria-label"] === "查看更早任务"));
  end.forEach(dispose => dispose());
});

test("task cards show processing counts and separately labelled start and end times", () => {
  const f = fixture();
  const task = { task_id: "synthetic-memory", task_type: "embedding", title: "记忆整理", status: "succeeded",
    status_message: "已完成", result_summary: "已处理 2 / 5 条", started_at_ms: 1000, finished_at_ms: 2000,
    progress_percentage: 40 };
  const elements = descendants(f.TaskCard({ task, displayTimezone: "Asia/Shanghai", acting: false, onRecover() {}, onOpenMemory() {} }));
  assert.ok(elements.some(item => item.props.children === "已处理 2 / 5 条"));
  const text = JSON.stringify(elements.map(item => item.props.children), (_, value) => typeof value === "symbol" ? undefined : value);
  assert.ok(text.includes("开始：") && text.includes("结束："));
});


test("switching account or backend synchronously discards the old scoped history cursor", () => {
  const f = fixture();
  f.renderRoot().props.onCursorChange("old-account-cursor");
  const old = f.renderRoot();
  assert.equal(old.props.cursor, "old-account-cursor");
  f.scopeState.sessionKey = "new-account-backend-session";
  const next = f.renderRoot();
  assert.equal(next.props.cursor, undefined);
  assert.notEqual(next.key, old.key);
});

test("memory trace uses role-scoped bounded pages and preserves the session boundary", async () => {
  const requests = [];
  const { taskCenterApi } = loadModule("../../../../app/lib/api/tasks.ts", {
    "./core": { request: async (url, options) => { requests.push({ url, options }); return { items: [] }; } },
  });
  const signal = new AbortController().signal;
  await taskCenterApi.fetchMemoryTrace("task/identity", 7, 50, { expectedSessionId: "current-session", signal }, "https://synthetic.invalid");
  assert.equal(requests[0].url, "/tasks/embedding/task%2Fidentity/memories?role_id=7&offset=50&limit=50");
  assert.equal(requests[0].options.expectedSessionId, "current-session");
  assert.equal(requests[0].options.signal, signal);
});
