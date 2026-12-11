import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const skeletonPrimitiveSource = readSourceFamily(new URL("../../../../app/components/ui/skeleton.tsx", import.meta.url), "utf8");
const skeletonsSource = readSourceFamily(new URL("../../../../app/components/loading/T2PageSkeletons.tsx", import.meta.url), "utf8");
const delayedBusySource = readSourceFamily(new URL("../../../../app/components/loading/useDelayedBusy.ts", import.meta.url), "utf8");
const chatSource = readSourceFamily(new URL("../../../../app/pages/Chat/Chat.tsx", import.meta.url), "utf8");
const diarySource = readSourceFamily(new URL("../../../../app/pages/Diary/Diary.tsx", import.meta.url), "utf8");
const memorySource = readSourceFamily(new URL("../../../../app/pages/Memory/Memory.tsx", import.meta.url), "utf8");
const rolesSource = readSourceFamily(new URL("../../../../app/pages/Roles/Roles.tsx", import.meta.url), "utf8");

test("game skeleton primitive supports semantic tones and shimmer control", () => {
  assert.match(skeletonPrimitiveSource, /tone\?:/);
  assert.match(skeletonPrimitiveSource, /shimmer\?:/);
  assert.match(skeletonPrimitiveSource, /motion\?:/);
  assert.match(skeletonPrimitiveSource, /data-skeleton-motion/);
  assert.match(skeletonPrimitiveSource, /t2-skeleton/);
  assert.doesNotMatch(skeletonPrimitiveSource, /animate-pulse rounded-md/);
});

test("game skeletons provide page-specific loading shapes", () => {
  assert.match(skeletonsSource, /export function ChatTranscriptSkeleton/);
  assert.match(skeletonsSource, /export function DiaryPageSkeleton/);
  assert.match(skeletonsSource, /export function MemoryGraphSkeleton/);
  assert.match(skeletonsSource, /export function RoleGridSkeleton/);
  assert.match(skeletonsSource, /export function RoleEditSkeleton/);
  assert.doesNotMatch(skeletonsSource, /SettingsPageSkeleton|ProfileSkeleton|TodayScheduleSkeleton|SubscriptionSkeleton|OrdersSkeleton/);
  assert.match(skeletonsSource, /data-skeleton-kind="chat-transcript"/);
  assert.match(skeletonsSource, /data-skeleton-kind="memory-graph"/);
  assert.match(skeletonsSource, /<svg/);
  assert.match(skeletonsSource, /<circle/);
  assert.match(skeletonsSource, /<line/);
  assert.doesNotMatch(skeletonsSource, /top-\[[^\]]+\] h-px w-\[[^\]]+\]/);
});

test("primary pages use shared game skeletons instead of generic bars", () => {
  assert.doesNotMatch(chatSource, /Array\.from\(\{ length: 3 \}\)[\s\S]*h-16/);
  assert.match(chatSource, /ChatTranscriptSkeleton/);
  assert.match(diarySource, /DiaryPageSkeleton/);
  assert.match(memorySource, /MemoryGraphSkeleton/);
  assert.match(rolesSource, /RoleGridSkeleton/);
});

test("role loading cards reuse the page rail without nesting another snap rail", () => {
  const roleGridSkeleton = skeletonsSource.match(
    /export function RoleGridSkeleton\(\)[\s\S]*?export function RoleEditSkeleton\(\)/,
  )?.[0];

  assert.ok(roleGridSkeleton, "RoleGridSkeleton source should be present");
  assert.match(rolesSource, /role-mobile-snap-rail[\s\S]*<RoleGridSkeleton \/>/);
  assert.match(roleGridSkeleton, /className="contents"/);
  assert.doesNotMatch(roleGridSkeleton, /role-mobile-snap-rail/);
  assert.match(roleGridSkeleton, /Array\.from\(\{ length: 4 \}\)/);
});

test("skeleton display is delayed to prevent loading flash", () => {
  assert.match(delayedBusySource, /delayMs = 120/);
  assert.match(delayedBusySource, /setTimeout/);
  assert.match(delayedBusySource, /clearTimeout/);
  assert.match(chatSource, /useDelayedBusy\(isBooting/);
  assert.match(rolesSource, /useDelayedBusy\(loading/);
});
