import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

function compile(file, dependencies) {
  const source = readFileSync(new URL(`../../../../app/pages/Chat/${file}.tsx`, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const exports = {};
  const jsx = (type, props) => ({ type, props });
  new Function("require", "exports", compiled)(name => ({
    react: { useEffect() {}, useLayoutEffect() {}, useId: () => "fixture-id", useState: value => [value, () => {}], useCallback: callback => callback, useMemo: compute => compute() },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-router": { Link: "Link", useNavigate: () => () => {} },
    "framer-motion": { useReducedMotion: () => true },
    "~/features/access/AccessProvider": { useAccess: () => ({ can: () => true, canVisit: () => true }) },
    "~/components/transition/SceneCut": { useSceneNavigate: () => () => {}, SceneLink: "Link" },
    "~/hooks/useT2Notice": { useT2Notice: () => ({}) },
    "~/lib/utils": { cn: (...values) => values.join(" ") },
    "~/lib/api/transport": { localGameReadsEnabled: () => false },
    "~/lib/error-details-preference": { useShowErrorDetails: () => [false, () => {}], sanitizeDiagnosticToken: value => value ?? null },
    "~/components/chat/messageReceipt": { lastUserMessageReceipt: () => null },
    "./failedMessageRecovery": { failedMessageNoticeText: () => ({}) },
    ...dependencies,
  })[name] ?? new Proxy({}, { get: (_, key) => key }), exports);
  return exports;
}
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  return [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)];
}

test("empty chat resolves creation, selection and failed-list states separately", () => {
  let reloads = 0;
  const state = { roles: [], loadedRoleList: true, error: null, loadRoles: () => { reloads++; } };
  const { ChatWelcome } = compile("ChatWelcome", { "~/stores": { useRoleStore: select => select(state) } });
  assert.equal(nodes(ChatWelcome()).find(n => n.type === "Link").props.to, "/workshop");
  state.roles = [{ role_id: 5 }];
  assert.equal(nodes(ChatWelcome()).find(n => n.type === "Link").props.to, "/roles");
  state.error = { message: "offline" };
  const failed = nodes(ChatWelcome());
  assert.equal(failed.some(n => n.type === "Link"), false);
  failed.find(n => n.type === "T2Button").props.onClick();
  assert.equal(reloads, 1);
});

test("a new native account can create its first local role", () => {
  const state = { roles: [], loadedRoleList: true, error: null, loadRoles() {} };
  const { ChatWelcome } = compile("ChatWelcome", {
    "~/stores": { useRoleStore: select => select(state) },
    "~/lib/api/transport": { localGameReadsEnabled: () => true },
    "~/features/access/AccessProvider": { useAccess: () => ({ canVisit: () => false }) },
  });
  assert.equal(nodes(ChatWelcome()).find(n => n.type === "Link").props.to, "/roles");
});

test("removing the active role ends the stale skeleton and removes the composer", () => {
  const store = { loadedRoleId: 5 };
  const { ChatPageView } = compile("ChatView", { "~/stores": {
    useChatStore: select => select(store), selectIsRoleTyping: () => false,
  }, "~/components/chat/chatSearchMode": {
    useChatSearchMode: select => select({ active: false, query: "", currentId: null }),
  }, "~/components/chat/useChatSearchWindow": {
    useChatSearchWindow: () => ({ messages: null, locate: async () => {} }),
  } });
  const scope = { config: { remoteReady: true, roleId: 0 }, features: {}, messages: [],
    showChatSkeleton: true, isBooting: true, proactiveFeedbackState: {}, stopTypingSignals: {},
  };
  const empty = nodes(ChatPageView({ scope }));
  assert.equal(empty.some(n => n.type === "ChatWelcome"), true);
  assert.equal(empty.some(n => n.type === "ChatTranscriptSkeleton" || n.type === "ChatPageComposer"), false);
  scope.config.roleId = 8;
  const loading = nodes(ChatPageView({ scope }));
  assert.equal(loading.some(n => n.type === "ChatTranscriptSkeleton"), true);
  scope.error = { message: "读取失败" };
  assert.equal(nodes(ChatPageView({ scope })).some(n => n.type === "ChatTranscriptSkeleton"), false);
});
