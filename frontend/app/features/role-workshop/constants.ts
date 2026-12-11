import { ROLE_NAME_TOO_LONG } from "~/lib/role-name";

import type { FieldKey } from "./types";

export const FIELD_LABELS: Record<FieldKey, { title: string }> = {
  background: { title: "背景故事" },
  speech_pattern: { title: "说话方式" },
  world_setting: { title: "世界设定" },
  extra_rules: { title: "额外规则" },
};

export const MAX_SEED_TAGS = 10;
export const SEED_TAG_MAX_LEN = 12;
// Duration of the duplicate-flash animation on a seed tag chip. MUST stay in
// sync with the `@keyframes workshop-seed-flash` animation duration in app.css.
export const SEED_TAG_FLASH_DURATION_MS = 320;



export const WORKSHOP_ERROR_MESSAGES: Record<string, string> = {
  "WS-1001": "角色名是必填的",
  "WS-1002": ROLE_NAME_TOO_LONG,
  "WS-1003": "作品名最长 120 字",
  "WS-1005": "请填写角色来自的作品，目前暂不支持原创角色",
  "WS-1004": "角色数据不完整，请回到第一步重新开始",
  "WS-1101": "任务不存在或已过期",
  "WS-1102": "任务已取消",
  "WS-1103": "现在不是搜索阶段，跳过检索来不及了",
  "WS-2002": "角色工坊所需模型尚未配置，请联系管理员检查模型用途配置",
  "WS-2003": "角色工坊需要联网检索，请联系管理员配置搜索用途的模型",
  "WS-2004": "AI 服务认证失败，请联系管理员检查连接配置",
  "WS-3001": "未找到角色资料，请核对角色名与作品",
  "WS-3002": "生成超时，请稍后重试",
  "WS-3003": "生成服务暂时繁忙，请稍后重试",
  "WS-3004": "生成失败，请稍后再试",
  "WS-3005": "部分内容未生成，可直接补充或重新生成",
  "WS-3006": "搜索站暂时要求人工验证，已停止自动重试；可以稍后再试，或跳过检索后手动补充资料",
  "WS-3007": "本次联网检索未完成，角色名和作品已保留。可稍后重试，或跳过检索继续并核对、补充设定。",
  "WS-3008": "生成内容未完整返回，请重试；已有内容已保留",
  "WS-3009": "未能连接官方模型服务，请求未发出，本次未扣费。",
  "WS-3010": "暂未确认官方模型的处理结果，请保留原任务号，避免重复提交。",
  "WS-3011": "官方模型请求未成功。可在任务中心核对原请求与费用。",
  "WS-3012": "模型已返回，本机未保存可用候选。可在任务中心核对费用。",
  "WS-4001": "保存失败，你的设定都还在，请重试",
  "WS-9999": "操作失败，请稍后重试",
};

export const PROGRESS_STEPS = [
  { stage: 1 as const, label: "基本信息" },
  { stage: 2 as const, label: "角色设定" },
  { stage: 3 as const, label: "初始记忆" },
];

export const STEP1_HEADING = "你想和谁对话？";
export const STEP2_HEADING = "确认角色设定";
export const STEP3_HEADING = "选择初始记忆";

export const STORAGE_KEY_PREFIX = "t2.workshop.draft.";
export const DRAFT_SCHEMA_VERSION = 3;
