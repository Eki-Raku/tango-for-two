import type { HistoryMessage } from "~/lib/api";
import { getPresetRole, isPresetRoleId, type PresetRole } from "~/data/preset-roles";

const PRESET_CHAT_STORAGE_PREFIX = "t2:preset-chat";

const isClient = () => typeof window !== "undefined" && typeof localStorage !== "undefined";

const getStorageKey = (roleId: number) => `${PRESET_CHAT_STORAGE_PREFIX}:${roleId}`;

const nextMessageId = (history: HistoryMessage[]) => {
  const lastId = Number(history.at(-1)?.id) || Date.now();
  return lastId + 1;
};

const hashText = (value: string) => {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash;
};

const pickByHash = <T,>(items: readonly T[], seed: string) => items[hashText(seed) % items.length];

const normalizeCue = (input: string) => {
  const condensed = input.replace(/\s+/g, " ").trim();
  if (!condensed) return "现在的心情";
  return condensed.length > 22 ? `${condensed.slice(0, 22)}…` : condensed;
};

const containsEmotion = (input: string) => /难过|委屈|想哭|焦虑|害怕|疲惫|孤单|失眠|烦|喜欢|想念|压力/.test(input);
const containsDecision = (input: string) => /怎么办|选择|决定|要不要|该不该|下一步|计划|怎么做|要怎么/.test(input);
const containsStory = (input: string) => /故事|如果|梦|画面|场景|回忆|记得|以后|今天/.test(input);

const buildSuReply = (input: string, historyLength: number) => {
  const cue = normalizeCue(input);
  const opening = pickByHash(
    [
      "嗯，我在听。",
      "先坐下吧，这句可以慢一点说。",
      "这件事，你应该憋了很久了吧。",
    ],
    `${input}:suwanqing:opening`
  );

  const body = containsDecision(input)
    ? `关于“${cue}”，先别急着翻到结局。你可以先告诉我，哪一个结果是你最舍不得放下的，我们一起从那里往回找。`
    : containsEmotion(input)
      ? `如果“${cue}”让你今天有点撑不住，就先不用把自己绷得那么紧。你可以慢慢说，我会像整理书页那样，陪你把这些情绪一张张放好。`
      : containsStory(input)
        ? `“${cue}”听起来像是一段还没写完的旁白。继续说吧，我想知道你真正停在了哪一页。`
        : `你提到“${cue}”，像把一本折了角的书重新递到我面前。你可以再往下说一点，我会认真接着看。`;

  const closing = historyLength > 6 ? "别急，我们已经慢慢接近答案了。" : "从这里开始就好，我陪你。";
  return `${opening}${body}${closing}`;
};

const buildLuReply = (input: string, historyLength: number) => {
  const cue = normalizeCue(input);
  const opening = pickByHash(
    [
      "行，先别乱。",
      "好，说重点。",
      "你肯来问我，总比一个人卡死强。",
    ],
    `${input}:luxinghe:opening`
  );

  const body = containsDecision(input)
    ? `“${cue}”这种问题，最浪费时间的就是一边犹豫一边内耗。你先告诉我：你真正想保住的是什么？目标定清楚了，后面就好拆。`
    : containsEmotion(input)
      ? `如果“${cue}”把你搞得有点烦，就先别硬撑。你可以把最难听、最没逻辑的那部分先扔给我，我帮你理顺。`
      : containsStory(input)
        ? `“${cue}”听起来不像小事。继续，说具体点。我需要知道卡点，不是听你在外面兜圈子。`
        : `你说到“${cue}”，说明这件事已经影响你有一阵了。下一层呢？真正让你动不了的那个点是什么？`;

  const closing = historyLength > 6 ? "至少现在，问题已经没刚才那么乱了。" : "来，继续。我还没嫌完你。";
  return `${opening}${body}${closing}`;
};

const buildYeReply = (input: string, historyLength: number) => {
  const cue = normalizeCue(input);
  const opening = pickByHash(
    [
      "先喝口热的，再说。",
      "嗯，我听着呢。",
      "你这句一开口，就知道今天不轻松。",
    ],
    `${input}:yezhiqiu:opening`
  );

  const body = containsDecision(input)
    ? `关于“${cue}”，别急着把自己逼到墙角。很多时候不是你不会选，是你太累了，累到连“想要什么”都顾不上。我们先把这一层找回来。`
    : containsEmotion(input)
      ? `如果“${cue}”让你今天格外疲惫，那就先在我这里歇一会儿。你不用表现得很厉害，我会把这份狼狈接得稳一点。`
      : containsStory(input)
        ? `“${cue}”听起来像今晚最适合慢慢说完的那件事。你继续讲，我给你留灯，也给你留时间。`
        : `你提到“${cue}”，我大概能想象你说这句话时的表情。别急，慢慢来，我在。`;

  const closing = historyLength > 6 ? "这会儿的你，已经比刚刚松一点了。" : "今晚先把话说完，别一个人闷着。";
  return `${opening}${body}${closing}`;
};

const buildPresetReply = (role: PresetRole, input: string, historyLength: number) => {
  switch (role.slug) {
    case "suwanqing":
      return buildSuReply(input, historyLength);
    case "luxinghe":
      return buildLuReply(input, historyLength);
    case "yezhiqiu":
      return buildYeReply(input, historyLength);
    default:
      return `我听见你在说“${normalizeCue(input)}”。继续说吧，我会认真听。`;
  }
};

const createInitialHistory = (role: PresetRole): HistoryMessage[] => [
  {
    id: Date.now(),
    role: "assistant",
    message: role.greeting,
    timestamp: Date.now(),
  },
];

const readPresetHistory = (roleId: number) => {
  if (!isClient()) return [] as HistoryMessage[];

  try {
    const raw = localStorage.getItem(getStorageKey(roleId));
    if (!raw) return [] as HistoryMessage[];
    const parsed = JSON.parse(raw) as HistoryMessage[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [] as HistoryMessage[];
  }
};

const writePresetHistory = (roleId: number, history: HistoryMessage[]) => {
  if (!isClient()) return;
  localStorage.setItem(getStorageKey(roleId), JSON.stringify(history));
};

export const loadPresetChatHistory = (roleId: number) => {
  const role = getPresetRole(roleId);
  if (!role) return [] as HistoryMessage[];

  const history = readPresetHistory(roleId);
  if (history.length > 0) {
    return history;
  }

  const initialHistory = createInitialHistory(role);
  writePresetHistory(roleId, initialHistory);
  return initialHistory;
};

export const appendPresetChat = (roleId: number, userInput: string) => {
  const role = getPresetRole(roleId);
  if (!role) {
    throw new Error("未找到对应的预设角色");
  }

  const history = loadPresetChatHistory(roleId);
  const userMessageId = nextMessageId(history);
  const assistantMessageId = userMessageId + 1;
  const timestamp = Date.now();
  const reply = buildPresetReply(role, userInput, history.length);

  const nextHistory: HistoryMessage[] = [
    ...history,
    {
      id: userMessageId,
      role: "user",
      message: userInput,
      timestamp,
    },
    {
      id: assistantMessageId,
      role: "assistant",
      message: reply,
      timestamp: timestamp + 1,
    },
  ];

  writePresetHistory(roleId, nextHistory);
  return nextHistory;
};

export { isPresetRoleId };
