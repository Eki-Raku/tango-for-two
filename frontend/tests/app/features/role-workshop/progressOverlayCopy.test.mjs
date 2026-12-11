// Unit tests for progressOverlayCopy.js (Commit 14).
//
// Pure copy + nudge derivation — no DOM, no React. The component itself
// (WorkshopProgressOverlay.tsx) is a thin shell that calls these and
// renders; its DOM behavior is exercised by the e2e checklist (Commit 19).

import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import test from "node:test";
import assert from "node:assert/strict";

import {
  formatElapsed,
  getNudgeLevel,
  getOverlayCopy,
  getWaitingTips,
  NUDGE_30S_MS,
  NUDGE_60S_MS,
  parseWorkshopWaitingTips,
  shardLabel,
  SHARD_LABELS,
  WORKSHOP_WAITING_TIPS,
} from "../../../../app/features/role-workshop/progressOverlayCopy.ts";

import { findVoiceLintHits } from "../../../../app/lib/voice-lint.ts";

// ---------- getNudgeLevel ----------

test("getNudgeLevel is 'none' below 30s", () => {
  assert.equal(getNudgeLevel(0), "none");
  assert.equal(getNudgeLevel(15_000), "none");
  assert.equal(getNudgeLevel(NUDGE_30S_MS - 1), "none");
});

test("getNudgeLevel is 'soft' from 30s up to 60s", () => {
  assert.equal(getNudgeLevel(NUDGE_30S_MS), "soft");
  assert.equal(getNudgeLevel(45_000), "soft");
  assert.equal(getNudgeLevel(NUDGE_60S_MS - 1), "soft");
});

test("getNudgeLevel is 'long' at 60s and beyond", () => {
  assert.equal(getNudgeLevel(NUDGE_60S_MS), "long");
  assert.equal(getNudgeLevel(120_000), "long");
});

// ---------- getOverlayCopy: titles ----------

test("memory task title is '整理记忆' regardless of phase", () => {
  for (const phase of ["fan_out", "post", null]) {
    const c = getOverlayCopy({ kind: "memory", phase, elapsedMs: 0 });
    assert.equal(c.title, "整理记忆", `phase=${phase}`);
  }
});

test("profile task title tracks phase", () => {
  assert.equal(getOverlayCopy({ kind: "profile", phase: "fan_out", elapsedMs: 0 }).title, "生成角色设定");
  assert.equal(getOverlayCopy({ kind: "profile", phase: "post", elapsedMs: 0 }).title, "整理结果");
  assert.equal(getOverlayCopy({ kind: "profile", phase: null, elapsedMs: 0 }).title, "准备生成");
  assert.equal(getOverlayCopy({ kind: "profile", phase: "search", elapsedMs: 0 }).title, "查找角色资料");
});

test("subtitle is empty in all states (the shard checklist does the talking)", () => {
  for (const kind of ["profile", "memory"]) {
    for (const phase of ["fan_out", "post", null]) {
      const c = getOverlayCopy({ kind, phase, elapsedMs: 0 });
      assert.equal(c.subtitle, "", `${kind} / ${phase}`);
    }
  }
});

// ---------- getOverlayCopy: nudges ----------

test("no nudge below 30s", () => {
  const c = getOverlayCopy({ kind: "profile", phase: "fan_out", elapsedMs: 5_000 });
  assert.equal(c.nudge, null);
});

test("soft nudge at 30s is the same factual reassurance for all stages", () => {
  for (const phase of ["fan_out", "post"]) {
    const c = getOverlayCopy({ kind: "profile", phase, elapsedMs: NUDGE_30S_MS });
    assert.equal(c.nudge, "正在生成，请稍候", `phase=${phase}`);
  }
  const m = getOverlayCopy({ kind: "memory", phase: "fan_out", elapsedMs: NUDGE_30S_MS });
  assert.equal(m.nudge, "正在生成，请稍候");
});

test("field generation never offers a search that has already ended", () => {
  const c = getOverlayCopy({ kind: "profile", phase: "fan_out", elapsedMs: NUDGE_60S_MS });
  assert.equal(c.nudge, "耗时较长，可以取消；已填写的内容会保留");
  const search = getOverlayCopy({ kind: "profile", phase: "search", elapsedMs: NUDGE_60S_MS });
  assert.equal(search.nudge, "跳过后将不参考本次检索");
});

test("long nudge at 60s in post phase points to cancel/retry", () => {
  const c = getOverlayCopy({ kind: "profile", phase: "post", elapsedMs: NUDGE_60S_MS });
  assert.equal(c.nudge, "耗时较长，可以取消；已填写的内容会保留");
  const m = getOverlayCopy({ kind: "memory", phase: "fan_out", elapsedMs: NUDGE_60S_MS });
  assert.equal(m.nudge, "耗时较长，可以取消；已填写的内容会保留");
});

// ---------- formatElapsed ----------

test("formatElapsed 0 is '0s'", () => {
  assert.equal(formatElapsed(0), "0s");
});

test("formatElapsed under 60s is plain seconds", () => {
  assert.equal(formatElapsed(7_500), "7s");
  assert.equal(formatElapsed(59_999), "59s");
});

test("formatElapsed at 60s+ is '分秒' shape", () => {
  assert.equal(formatElapsed(60_000), "1分00秒");
  assert.equal(formatElapsed(75_000), "1分15秒");
  assert.equal(formatElapsed(125_500), "2分05秒");
});

test("formatElapsed clamps negative to 0s (clock skew defense)", () => {
  assert.equal(formatElapsed(-100), "0s");
});

// ---------- shardLabel ----------

test("shardLabel returns Chinese label for known keys", () => {
  assert.equal(shardLabel("background"), "背景");
  assert.equal(shardLabel("personality"), "性格");
  assert.equal(shardLabel("memory"), "记忆候选");
});

test("shardLabel falls back to raw key for unknown shards (forward-compat)", () => {
  assert.equal(shardLabel("future_shard_xyz"), "future_shard_xyz");
});

test("SHARD_LABELS covers the four fields plus personality and memory", () => {
  for (const k of [
    "background",
    "speech_pattern",
    "world_setting",
    "extra_rules",
    "personality",
    "memory",
  ]) {
    assert.ok(SHARD_LABELS[k], `missing label for ${k}`);
  }
});

// ---------- voice-lint ----------

test("all overlay copy strings pass voice-lint", () => {
  // Walk the full nudge / title cross-product and assert no forbidden patterns.
  const seen = new Set();
  for (const kind of ["profile", "memory"]) {
    for (const phase of ["fan_out", "post", null]) {
      for (const elapsedMs of [0, NUDGE_30S_MS, NUDGE_60S_MS]) {
        const c = getOverlayCopy({ kind, phase, elapsedMs });
        seen.add(c.title);
        seen.add(c.subtitle);
        if (c.nudge) seen.add(c.nudge);
      }
    }
  }
  for (const label of Object.values(SHARD_LABELS)) seen.add(label);

  for (const s of seen) {
    if (!s) continue;
    const hits = findVoiceLintHits(s);
    assert.equal(hits.length, 0, `voice-lint hit on "${s}": ${JSON.stringify(hits)}`);
  }
});

// ---------- shared task substages ----------

import { shardSubstageLabel } from "../../../../app/features/role-workshop/progressOverlayCopy.ts";

test("shardSubstageLabel exposes actual memory task phases", () => {
  assert.equal(shardSubstageLabel("memory", "prepare"), "整理输入");
  assert.equal(shardSubstageLabel("memory", "generate"), "生成记忆");
  assert.equal(shardSubstageLabel("memory", "validate"), "核对结果");
});

// ---------- waiting tips ----------

test("getWaitingTips serves 24 shuffled blind-box tips without voice-lint hits", () => {
  assert.equal(WORKSHOP_WAITING_TIPS.length, 24);
  const profileTipsA = getWaitingTips({ kind: "profile", phase: "fan_out", seed: "task-alpha" });
  const profileTipsB = getWaitingTips({ kind: "profile", phase: "fan_out", seed: "task-beta" });
  assert.equal(profileTipsA.length, 24);
  assert.equal(profileTipsA.some((tip) => tip.id === "feat-personal-models"), true);
  assert.equal(profileTipsA.some((tip) => tip.id === "feat-card-flip"), true);
  assert.equal(profileTipsA.some((tip) => tip.category === "banter"), true);
  assert.notDeepEqual(profileTipsA.map((t) => t.id), profileTipsB.map((t) => t.id));

  const regenPersonality = getWaitingTips({ kind: "profile", phase: "fan_out", field: "personality", seed: "t1" });
  assert.equal(regenPersonality[0]?.id, "field-personality");

  const memoryTips = getWaitingTips({ kind: "memory", phase: "fan_out", seed: "t2" });
  assert.equal(memoryTips[0]?.id, "feat-memory-links");

  for (const tip of WORKSHOP_WAITING_TIPS) {
    assert.deepEqual(findVoiceLintHits(tip.title), []);
    assert.deepEqual(findVoiceLintHits(tip.body), []);
  }

  const parsed = parseWorkshopWaitingTips([
    { id: "a", category: "banter", title: "测试标题", body: "测试正文", enabled: true },
    { id: "c", body: "仅含正文的极简语句", enabled: true },
    { id: "b", category: "feature", title: "停用词条", body: "不应显示", enabled: false },
    { id: "a", category: "feature", title: "重复 ID", body: "应去重", enabled: true },
  ]);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]?.categoryLabel, "片场絮语");
  assert.equal(parsed[1]?.body, "仅含正文的极简语句");
});

test("WorkshopProgressOverlay separates hover/focus/manual pause, resets interval on task change, and keeps actions unclipped", () => {
  const state = [];
  const effects = [];
  let cursor = 0;
  let pending = [];
  let intervalId = 0;
  const intervals = [];
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial;
      return [state[i], (next) => { state[i] = typeof next === "function" ? next(state[i]) : next; }];
    },
    useMemo(fn, deps) {
      const i = cursor++;
      const prev = state[i];
      if (!prev || deps.some((d, idx) => !Object.is(d, prev.deps[idx]))) state[i] = { deps, value: fn() };
      return state[i].value;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = effects[i];
      if (!prev || deps.some((d, idx) => !Object.is(d, prev.deps[idx]))) {
        pending.push(() => {
          prev?.cleanup?.();
          effects[i] = { deps, cleanup: fn() };
        });
      }
    },
  };
  const jsx = (type, props) => ({ type, props });
  const copyMod = { formatElapsed, getOverlayCopy, getWaitingTips, shardLabel, shardSubstageLabel: () => null };
  const source = readFileSync(new URL("../../../../app/features/role-workshop/components/WorkshopProgressOverlay.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(code, {
    exports: mod.exports,
    module: mod,
    setInterval(fn, ms) {
      const entry = { id: ++intervalId, fn, ms, cleared: false };
      if (ms === 6500) intervals.push(entry);
      return entry;
    },
    clearInterval(entry) {
      if (entry) entry.cleared = true;
    },
    window: undefined,
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (name === "~/components/ui/t2-button") return { T2Button: "T2Button" };
      if (name === "../progressOverlayCopy") return copyMod;
      return {};
    },
  });

  const nodes = (tree) => (!tree || typeof tree !== "object" ? [] : [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)]);
  const render = (props) => {
    cursor = 0;
    pending = [];
    const tree = mod.exports.default(props);
    pending.forEach((fn) => fn());
    return tree;
  };
  const env = (task_id) => ({
    task_id,
    kind: "profile",
    phase: "fan_out",
    state: "running",
    elapsed_ms: 1000,
    shards: [{ key: "background", state: "running" }],
  });

  let tree = render({
    envelope: env("task-1"),
    cancelling: false,
    skipSearchVisible: false,
    cancelEnabled: true,
    skipSearchEnabled: false,
    progressPct: 20,
    onCancel() {},
    onSkipSearch() {},
  });

  // Outer card avoids aria-busy="true", separates scroll body from fixed actions footer
  const all = nodes(tree);
  assert.equal(all.find((n) => n.props?.className === "workshop-progress-overlay")?.props?.["aria-busy"], undefined);
  const scrollWrap = all.find((n) => String(n.props?.className || "").includes("workshop-progress-scroll"));
  const actionsWrap = all.find((n) => n.props?.className === "workshop-progress-actions");
  assert.ok(scrollWrap && actionsWrap);
  assert.equal(nodes(scrollWrap).includes(actionsWrap), false);

  // Task switch resets tip interval cleanly even with same tip list length
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].cleared, false);
  tree = render({
    envelope: env("task-2"),
    cancelling: false,
    skipSearchVisible: false,
    cancelEnabled: true,
    skipSearchEnabled: false,
    progressPct: 30,
    onCancel() {},
    onSkipSearch() {},
  });
  assert.equal(intervals[0].cleared, true);
  assert.equal(intervals.length, 2);

  // Hover + focus pause independently: leaving hover while focus stays must remain paused
  const aside = nodes(tree).find((n) => n.props?.className === "workshop-progress-tips");
  aside.props.onMouseEnter();
  aside.props.onFocus();
  tree = render({
    envelope: env("task-2"),
    cancelling: false,
    skipSearchVisible: false,
    cancelEnabled: true,
    skipSearchEnabled: false,
    progressPct: 40,
    onCancel() {},
    onSkipSearch() {},
  });
  assert.equal(intervals[1].cleared, true);

  nodes(tree).find((n) => n.props?.className === "workshop-progress-tips").props.onMouseLeave();
  tree = render({
    envelope: env("task-2"),
    cancelling: false,
    skipSearchVisible: false,
    cancelEnabled: true,
    skipSearchEnabled: false,
    progressPct: 45,
    onCancel() {},
    onSkipSearch() {},
  });
  assert.equal(intervals.length, 2, "must stay paused while focus remains inside tips");

  // Blur clears focus pause, then manual pause button keeps rotation paused until toggled again
  nodes(tree).find((n) => n.props?.className === "workshop-progress-tips").props.onBlur({
    currentTarget: { contains: () => false },
    relatedTarget: null,
  });
  tree = render({
    envelope: env("task-2"),
    cancelling: false,
    skipSearchVisible: false,
    cancelEnabled: true,
    skipSearchEnabled: false,
    progressPct: 50,
    onCancel() {},
    onSkipSearch() {},
  });
  assert.equal(intervals.length, 3);

  // Manual navigation populates the polite live region, and auto-advance clears it cleanly
  const liveText = () => nodes(tree).find((n) => n.props?.className === "workshop-progress-sr-only")?.props?.children;
  assert.equal(liveText(), "");
  nodes(tree).find((n) => n.props?.["aria-label"] === "下一条提示").props.onClick();
  tree = render({
    envelope: env("task-2"),
    cancelling: false,
    skipSearchVisible: false,
    cancelEnabled: true,
    skipSearchEnabled: false,
    progressPct: 50,
    onCancel() {},
    onSkipSearch() {},
  });
  assert.ok(String(liveText()).length > 0);
  intervals[2].fn();
  tree = render({
    envelope: env("task-2"),
    cancelling: false,
    skipSearchVisible: false,
    cancelEnabled: true,
    skipSearchEnabled: false,
    progressPct: 52,
    onCancel() {},
    onSkipSearch() {},
  });
  assert.equal(liveText(), "");
  assert.equal(nodes(tree).find((n) => n.props?.className === "workshop-progress-tip-counter"), undefined);
  assert.equal(nodes(tree).find((n) => n.props?.className === "workshop-progress-tip-head"), undefined);
  assert.equal(nodes(tree).find((n) => n.props?.className === "workshop-progress-tip-badge"), undefined);
  assert.equal(nodes(tree).find((n) => n.props?.className === "workshop-progress-tip-body")?.props?.children?.type, "p");
  assert.equal(nodes(tree).find((n) => n.props?.children === "暂停轮播"), undefined);

  effects.forEach((e) => e?.cleanup?.());
});
