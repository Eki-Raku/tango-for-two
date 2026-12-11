import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
const read = path => readFileSync(new URL(`../../../../app/${path}`, import.meta.url), "utf8");

test("the two role upload entrances delegate file selection to the public trigger", () => {
  for (const file of ["AppearanceReferencePack", "RoleStickerManager"]) {
    const source = read(`components/role/${file}.tsx`);
    assert.match(source, /<T2FileTrigger\b/);
    assert.doesNotMatch(source, /type="file"|currentTarget\.files|currentTarget\.value/);
  }
  const appearance = read("components/role/AppearanceReferencePack.tsx");
  assert.match(appearance, /aria-describedby=\{capacityId\}/);
  assert.match(appearance, /<p id=\{capacityId\}[^>]*>最多保留 \{maxReferences\} 张参考图/);
});

test("four capability panels reuse pure presentation without moving policy to UI", () => {
  for (const file of ["DeepRecallPanel", "SharingCapabilityPanel", "LifeIntensityPanel"]) {
    const source = read(`components/role/${file}.tsx`);
    assert.match(source, /<T2StatusCard\b/);
    assert.doesNotMatch(source, /rounded-xl border border-border\/50 bg-background\/35 p-3/);
  }
  const interest = read("components/role/InterestProjectPanel.tsx");
  assert.match(interest, /<CreditsMeter title="兴趣" cycle=\{state\?\.interest_usage\?\.cycle\} usage=\{state\?\.interest_usage\} loading=\{reading\} error=\{error\}/);
  assert.match(interest, /<p role="status"/);
  assert.match(interest, /上次生活处理失败，稍后重试；已有成果保留。/);
  assert.match(interest, /生活推进因账号Credits额度暂停，项目等待恢复。/);
  assert.doesNotMatch(interest, /rounded-xl border border-border\/50 bg-background\/35 p-3/);
  assert.doesNotMatch(read("components/usage/CreditsMeter.tsx"), /request\(|useEffect|useState|budget_paused/);
  assert.doesNotMatch(read("components/ui/t2-status-card.tsx"), /request\(|enabled|effective|useEffect|useState|budget_paused/);
});

test("worldline month actions use T2Button and entries expose native expandable details", () => {
  const source = read("pages/TodaySchedule/RoleWorldline.tsx");
  assert.doesNotMatch(source, /<button\b|--worldline-popover-x|addEventListener|getBoundingClientRect/);
  assert.match(source, /<T2Button/);
  assert.match(source, /<nav aria-label="切换月份"/);
  assert.match(source, /<details key=\{entry\.calendar_ref\}/);
  assert.match(source, /<summary>/);
  assert.match(source, /entry\.title/);
  assert.match(source, /dateRangeLabel\(entry\)/);
  assert.match(source, /entry\.note \|\| "没有补充说明"/);
  assert.doesNotMatch(source, /T2Help|role="tooltip"/);
});
