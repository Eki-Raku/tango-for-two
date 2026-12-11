/**
 * Pure helpers for WorkshopProgressOverlay copy + nudge thresholds.
 *
 * Splitting these out of the React component lets us unit-test the copy
 * lattice without spinning up a DOM, and keeps voice-lint failures
 * fixable in one file. The component itself becomes a thin render shell.
 *
 * Copy rules (project §1 of voice-lint):
 *   - Title is the function name. "生成中" / "整理记忆中", not "AI 正在为您准备..."
 *   - No instructional prose. Show the state, not "请稍候".
 *   - No marketing copy in chrome. No emoji, no exclamations.
 */
import type { TaskKind, TaskPhase } from "./types";

// Thresholds in ms. The 30s and 60s nudges match plan §3.6 — the user has
// been waiting long enough that they need to know it's not stuck.
export const NUDGE_30S_MS = 30_000;
export const NUDGE_60S_MS = 60_000;

export type NudgeLevel = "none" | "soft" | "long";

export function getNudgeLevel(elapsedMs: number): NudgeLevel {
  if (elapsedMs >= NUDGE_60S_MS) return "long";
  if (elapsedMs >= NUDGE_30S_MS) return "soft";
  return "none";
}

export type OverlayCopy = {
  /** One-word title — name of the function in progress. */
  title: string;
  /** Sub-text below the title. May be empty when state has its own affordance. */
  subtitle: string;
  /** Optional nudge line; only shown when getNudgeLevel != "none". */
  nudge: string | null;
};

/**
 * Compose the static title + subtitle for the current task kind, phase,
 * and elapsed time.
 *
 * The phase parameter is what the reducer exposes as envelope.phase ∈
 * {search, fan_out, post, null}. Memory tasks only ever see fan_out (the
 * runner labels it that way for symmetry).
 */
export function getOverlayCopy(args: {
  kind: TaskKind;
  phase: TaskPhase;
  elapsedMs: number;
  canSkipSearch?: boolean;
}): OverlayCopy {
  const { kind, phase, elapsedMs } = args;

  // Memory tasks — a single shard, single LLM call.
  if (kind === "memory") {
    return {
      title: "整理记忆",
      subtitle: "",
      nudge: _nudgeFor(elapsedMs, "memory"),
    };
  }

  if (phase === "search") {
    return {
      title: "查找角色资料",
      subtitle: "",
      nudge: elapsedMs >= NUDGE_60S_MS
        ? "跳过后将不参考本次检索"
        : null,
    };
  }

  // Profile tasks: title tracks the phase, subtitle is empty (the shard
  // checklist below the title does the storytelling).
  if (phase === "fan_out") {
    return {
      title: "生成角色设定",
      subtitle: "",
      nudge: _nudgeFor(elapsedMs, "profile_post"),
    };
  }
  // No phase yet means preparation, never completed result processing.
  return {
    title: phase === "post" ? "整理结果" : "准备生成",
    subtitle: "",
    nudge: _nudgeFor(elapsedMs, "profile_post"),
  };
}

function _nudgeFor(
  elapsedMs: number,
  stage: "memory" | "profile_post",
): string | null {
  const level = getNudgeLevel(elapsedMs);
  if (level === "none") return null;
  if (level === "soft") {
    return "正在生成，请稍候";
  }
  // 60s: actionable hint.
  return "耗时较长，可以取消；已填写的内容会保留";
}

/**
 * Format elapsed milliseconds as "Xs" or "M分S秒". Used in the overlay's
 * timer line.
 */
export function formatElapsed(elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}分${s.toString().padStart(2, "0")}秒`;
}

/**
 * Friendly shard-key labels for the checklist row. The runner uses the
 * raw keys ('search', 'background', ...); the overlay shows
 * Chinese labels.
 */
export const SHARD_LABELS: Record<string, string> = {
  background: "背景",
  speech_pattern: "口吻",
  world_setting: "世界设定",
  extra_rules: "额外规则",
  personality: "性格",
  memory: "记忆候选",
};

export function shardLabel(key: string): string {
  return SHARD_LABELS[key] ?? key;
}

export const MEMORY_SUBSTAGE_LABELS: Record<string, string> = {
  prepare: "整理输入",
  generate: "生成记忆",
  retry: "调整后重试",
  validate: "核对结果",
};

export function shardSubstageLabel(
  shardKey: string,
  substage: string | null | undefined,
): string | null {
  if (!substage) return null;
  if (shardKey === "memory") return MEMORY_SUBSTAGE_LABELS[substage] ?? null;
  return null;
}

export type WaitingTipCategory = "field" | "feature" | "banter";

export type WorkshopWaitingTip = {
  id: string;
  category: WaitingTipCategory;
  categoryLabel: "设定冷知识" | "功能巧思" | "片场絮语";
  title: string;
  body: string;
};

const CATEGORY_LABEL_MAP: Record<WaitingTipCategory, WorkshopWaitingTip["categoryLabel"]> = {
  feature: "功能巧思",
  field: "设定冷知识",
  banter: "片场絮语",
};

export const WORKSHOP_TIPS_STORAGE_KEY = "t2.workshop.waiting_tips.v1";

export const WORKSHOP_WAITING_TIPS: readonly WorkshopWaitingTip[] = [
  {
    id: "feat-card-flip",
    category: "feature",
    categoryLabel: "功能巧思",
    title: "翻过来，还有一面",
    body: "角色卡可以翻面。正面适合打照面，背面留给想多了解一点的你。",
  },
  {
    id: "feat-card-pin",
    category: "feature",
    categoryLabel: "功能巧思",
    title: "给常见面的人留个前排",
    body: "常聊的角色可以在角色列表里置顶。下次来找人，少翻两页名单。",
  },
  {
    id: "feat-personal-models",
    category: "feature",
    categoryLabel: "功能巧思",
    title: "聊天搭档可以换班",
    body: "在「设置 → 个人模型」可以切换平台模型，也可以选择自己配置的模型。想换一种聊天质感，可以从这里试起。",
  },
  {
    id: "feat-contact-rhythm",
    category: "feature",
    categoryLabel: "功能巧思",
    title: "问候也有自己的拍子",
    body: "在能力页可以调节角色主动联系的节奏。想多一点偶遇，或留一点清静，都有得选。",
  },
  {
    id: "feat-usage-meter",
    category: "feature",
    categoryLabel: "功能巧思",
    title: "出发前看一眼仪表",
    body: "能力页的额度仪表能帮你掌握用量。准备连聊几轮时，先看一眼心里更有数。",
  },
  {
    id: "feat-memory-links",
    category: "feature",
    categoryLabel: "功能巧思",
    title: "星星之间有线索",
    body: "在记忆图谱里沿着关联浏览，有时会从一杯咖啡找到那场没说完的对话。",
  },
  {
    id: "feat-memory-correction",
    category: "feature",
    categoryLabel: "功能巧思",
    title: "把记错的那一笔改回来",
    body: "发现角色把周五记成了周四？可以在记忆里纠正那条记录，给下次聊起这件事留个准信。",
  },
  {
    id: "feat-diary",
    category: "feature",
    categoryLabel: "功能巧思",
    title: "借角色的眼睛看一天",
    body: "日记是角色用第一人称写的。读到「那天」时，可以先看时间锚点，再猜是哪一次道别。",
  },
  {
    id: "feat-two-clocks",
    category: "feature",
    categoryLabel: "功能巧思",
    title: "同一刻，两种天色",
    body: "留意双时区带来的微妙色温变化。你这边刚泡好早茶，角色那边也许已经到了收灯的时候。",
  },
  {
    id: "feat-message-burst",
    category: "feature",
    categoryLabel: "功能巧思",
    title: "话没说完，接着发",
    body: "短时间连发的几条消息会合在一起理解。看到输入气泡时，也许对方正在琢磨怎么把整段话接住。",
  },
  {
    id: "feat-theme",
    category: "feature",
    categoryLabel: "功能巧思",
    title: "把灯光调到顺眼",
    body: "主题可以选浅色、深色或跟随系统。想让界面随设备一起换灯光，选跟随系统就好。",
  },
  {
    id: "feat-sound-haptics",
    category: "feature",
    categoryLabel: "功能巧思",
    title: "静一点，或留一点回响",
    body: "声音和微触觉可以分别开关。想在深夜静静聊天，可以只保留你喜欢的那一种反馈。",
  },
  {
    id: "field-background",
    category: "field",
    categoryLabel: "设定冷知识",
    title: "往事会跟着角色进场",
    body: "背景写角色走过的路。曾经开过花店的人，看到桌上一束旧花，也许会先想起怎么修枝。",
  },
  {
    id: "field-world",
    category: "field",
    categoryLabel: "设定冷知识",
    title: "让世界先立几条规矩",
    body: "世界设定交代故事发生在哪里、那里平常怎么运转。城里如果没有月亮，夜归的人总得另找一盏灯。",
  },
  {
    id: "field-voice",
    category: "field",
    categoryLabel: "设定冷知识",
    title: "同一句话，也有不同尾音",
    body: "口吻决定角色怎么开口。把惯用称呼或说话节奏写进去，比写一个笼统的「很有个性」更容易听出差别。",
  },
  {
    id: "field-extra-rules",
    category: "field",
    categoryLabel: "设定冷知识",
    title: "把例外写在便签上",
    body: "额外规则适合写具体的约定。比如「在外人面前用全名称呼我」，角色就多了一条能照做的线索。",
  },
  {
    id: "field-personality",
    category: "field",
    categoryLabel: "设定冷知识",
    title: "性格是平常的起点",
    body: "性格基线描述角色平常如何反应。一个慢热的人也会主动开口，只是可能先问你要不要添茶。",
  },
  {
    id: "field-specific-detail",
    category: "field",
    categoryLabel: "设定冷知识",
    title: "给习惯找个落脚处",
    body: "写背景时，试着给一个习惯配上具体场景。「下雨就想听旧唱片」比「怀旧」多了一幕可聊的戏。",
  },
  {
    id: "banter-makeup",
    category: "banter",
    categoryLabel: "片场絮语",
    title: "化妆镜前再等一下",
    body: "后台正在换装。角色已经第三次保证，这回真的是最后一件外套。",
  },
  {
    id: "banter-notebook",
    category: "banter",
    categoryLabel: "片场絮语",
    title: "那本旧笔记藏得真好",
    body: "角色正在翻找旧笔记本，先找到了两张票根。至于哪一张更值得留，后台暂时没有共识。",
  },
  {
    id: "banter-coffee",
    category: "banter",
    categoryLabel: "片场絮语",
    title: "咖啡暂由道具组保管",
    body: "桌上那杯咖啡摆得很像真的。角色还没喝，道具组已经替它续过两回了。",
  },
  {
    id: "banter-lines",
    category: "banter",
    categoryLabel: "片场絮语",
    title: "台词先在走廊排一遍",
    body: "角色把打招呼练了三种语气。最后选了最自然的一句，正是第一句。",
  },
  {
    id: "banter-umbrella",
    category: "banter",
    categoryLabel: "片场絮语",
    title: "晴天也把伞带上",
    body: "有人把伞放在门边，说是下一场要用。后台没人记得下一场下雨，但伞已经把自己准备好了。",
  },
  {
    id: "banter-chair",
    category: "banter",
    categoryLabel: "片场絮语",
    title: "这把椅子给你留着",
    body: "后台正把会吱呀响的椅子搬远一点。待会儿要是有人先笑，至少可以排除椅子。",
  },
];

const FIELD_TO_TIP_ID: Record<string, string> = {
  background: "field-background",
  world_setting: "field-world",
  speech_pattern: "field-voice",
  extra_rules: "field-extra-rules",
  personality: "field-personality",
  memory: "feat-memory-links",
};

/** 校验并归一化从管理后台拉取的候场词库列表（兼容仅有 body 的极简词条）。 */
export function parseWorkshopWaitingTips(raw: unknown): WorkshopWaitingTip[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: WorkshopWaitingTip[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (record.enabled === false) continue;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    const body = typeof record.body === "string" ? record.body.trim() : "";
    if (!id || seen.has(id) || !body) continue;
    const category: WaitingTipCategory =
      record.category === "feature" || record.category === "field" || record.category === "banter"
        ? record.category
        : "feature";
    const rawTitle = typeof record.title === "string" ? record.title.trim() : "";
    const title = rawTitle || body.slice(0, 18);
    seen.add(id);
    out.push({
      id,
      category,
      categoryLabel: CATEGORY_LABEL_MAP[category],
      title,
      body,
    });
  }
  return out;
}

export function readCachedWaitingTips(): readonly WorkshopWaitingTip[] {
  try {
    if (typeof localStorage === "undefined") return WORKSHOP_WAITING_TIPS;
    const raw = localStorage.getItem(WORKSHOP_TIPS_STORAGE_KEY);
    if (!raw) return WORKSHOP_WAITING_TIPS;
    const parsed = JSON.parse(raw) as { items?: unknown; synced?: boolean };
    if (!parsed || !parsed.synced || !Array.isArray(parsed.items)) return WORKSHOP_WAITING_TIPS;
    return parseWorkshopWaitingTips(parsed.items);
  } catch {
    return WORKSHOP_WAITING_TIPS;
  }
}

export function writeCachedWaitingTips(rawItems: unknown, version?: string): readonly WorkshopWaitingTip[] {
  const normalized = parseWorkshopWaitingTips(rawItems);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(
        WORKSHOP_TIPS_STORAGE_KEY,
        JSON.stringify({ synced: true, version: version ?? "", items: normalized }),
      );
    }
  } catch {
    // 忽略受限环境下的本地存储错误
  }
  return normalized;
}

function deterministicShuffle<T>(items: readonly T[], seedText: string): T[] {
  const result = [...items];
  if (result.length < 2) return result;
  let hash = 2166136261;
  for (let i = 0; i < seedText.length; i++) {
    hash ^= seedText.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  let state = (hash >>> 0) || 1;
  for (let i = result.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);
    const tmp = result[i];
    result[i] = result[j];
    result[j] = tmp;
  }
  return result;
}

/** 按任务、可选字段与盲盒随机顺序编排等待期间的小贴士队列（不暴露总条数）。 */
export function getWaitingTips(args: {
  kind: TaskKind;
  phase: TaskPhase;
  field?: string;
  tips?: readonly WorkshopWaitingTip[];
  seed?: string;
}): WorkshopWaitingTip[] {
  const { kind, field, tips, seed } = args;
  const source = tips ?? WORKSHOP_WAITING_TIPS;
  if (source.length === 0) return [];
  const preferredId = field
    ? FIELD_TO_TIP_ID[field]
    : kind === "memory"
      ? FIELD_TO_TIP_ID.memory
      : undefined;
  const preferred = preferredId ? source.find((tip) => tip.id === preferredId) : undefined;
  const rest = preferred ? source.filter((tip) => tip.id !== preferred.id) : source;
  const shuffledRest = deterministicShuffle(rest, `${seed || "default"}:${kind}:${field || ""}`);
  return preferred ? [preferred, ...shuffledRest] : shuffledRest;
}
