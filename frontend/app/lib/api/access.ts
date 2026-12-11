import type { CapabilityKey } from "./core";

export type AccessRole = { id: number; code: string; name: string; level: number; enabled: boolean; builtin: boolean };
export type AccessMenu = { id: number; code: string; name: string; path: string; parent_id: number | null; sort_order: number; enabled: boolean; children?: AccessMenu[] };
export type PendingPackage = { group_id: number; group_name: string; commercial_tier: number | null; effective_at: string; expires_at: string };
export type UserGroup = { commercial_tier: number | null; pending?: PendingPackage | null; id: number; code: string; name: string; enabled: boolean; builtin: boolean; package_id: number; credits_per_cycle: string | null; expires_at?: string | null };
export type GatewaySyncStatus = {
  desired_state: string | null;
  state: string;
  last_verified_at: string | null;
  last_error_code?: string | null;
};

export type RoutePricing =
  | {
      mode: "token";
      input_per_1m: string;
      output_per_1m: string;
    }
  | {
      mode: "request";
      unit_rate: string;
    }
  | {
      mode: "tiered_expr";
    };

export type AccessSnapshot = {
  role: AccessRole;
  permissions: string[];
  menus: AccessMenu[];
  group: UserGroup & { package_revision_id: number; expires_at: string | null };
  platform_package?: PersonalModels["platform_package"] | null;
  gateway_sync?: GatewaySyncStatus;
  development_clock_enabled: boolean;
};
export type ModelPurpose = CapabilityKey;
export type PackageRoute = { purpose: ModelPurpose; model_name: string; thinking: boolean; web_search_adapter: string; fallback_to_platform?: boolean; pricing?: RoutePricing | null };
export type PrivateConnection = { id: number; name: string; base_url: string; has_api_key: boolean; enabled: boolean; revision: number; protocol?: "openai" | "anthropic" };
export type PersonalRoute = PackageRoute & { source: "platform" | "custom" | "inherit"; connection_id: number | null };
export type MemoryRetrievalMode = "hybrid" | "full_text" | "semantic";
export type PersonalModels = { memory_retrieval_mode?: MemoryRetrievalMode; purposes: ModelPurpose[]; readonly_purposes?: ModelPurpose[]; route_parents?: Partial<Record<ModelPurpose, ModelPurpose>>; routes: PersonalRoute[]; connections: PrivateConnection[]; platform_package: { id: number; name: string; revision_id: number; routes: PackageRoute[] }; platform_package_sync_status?: "fresh" | "cached" | "unavailable"; group: UserGroup };
export type ModelPurposeItem = { value: ModelPurpose; label: string; parent?: ModelPurpose };
export const MODEL_PURPOSES: ModelPurposeItem[] = [
  { value: "chat", label: "聊天" },
  { value: "vision", label: "视觉", parent: "chat" },
  { value: "calendar", label: "月历", parent: "chat" },
  { value: "schedule", label: "日程", parent: "chat" },
  { value: "life", label: "自主生活", parent: "chat" },
  { value: "diary", label: "日记", parent: "chat" },
  { value: "contact", label: "主动联系", parent: "chat" },
  { value: "workshop", label: "角色工坊", parent: "chat" },
  { value: "memory", label: "记忆" },
  { value: "deep_recall", label: "深度回顾", parent: "memory" },
  { value: "intent", label: "意图识别" },
  { value: "image", label: "图像生成" },
  { value: "web_search", label: "网页搜索" },
  { value: "rerank", label: "重排" },
  { value: "embedding", label: "向量" },
];
export const MODEL_PURPOSE_PARENTS: Partial<Record<ModelPurpose, ModelPurpose>> = Object.fromEntries(
  MODEL_PURPOSES.filter((item): item is ModelPurposeItem & { parent: ModelPurpose } => Boolean(item.parent))
    .map((item) => [item.value, item.parent]),
);
export const READONLY_PLATFORM_PURPOSES: readonly ModelPurpose[] = ["web_search", "rerank", "embedding"];
export const THINKING_CAPABLE_PURPOSES: ReadonlySet<ModelPurpose> = new Set([
  "chat", "vision", "calendar", "schedule", "life", "diary", "contact", "workshop",
  "memory", "deep_recall", "intent",
]);
export const SEARCH_ADAPTERS = [
  { value: "", label: "未配置" }, { value: "application", label: "网页检索 + 模型整理" },
  { value: "openai_responses", label: "OpenAI Responses" }, { value: "openai_chat_search", label: "OpenAI Chat" },
  { value: "anthropic_web_search", label: "Anthropic Messages" }, { value: "search_api", label: "搜索引擎 API" },
];
