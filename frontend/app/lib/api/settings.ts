import {
  type CapabilityKey,
  type ProviderCatalogSource,
  type PushPreviewLevel,
} from "./core";

export type ProviderConfig = {
  display_name?: string;
  catalog_source?: ProviderCatalogSource;
  readonly?: boolean;
  cloned_from?: string;
  provider_kind?: string;
  web_search_adapter?: string;
  base_url: string;
  api_key: string;
  use_proxy?: boolean;
  proxy_url?: string;
  api_format?: string;
  endpoints?: Record<string, string>;
  models?: Record<string, string>;
  models_list?: string[];
  thinking_enabled?: Record<string, boolean>;
};

export type SearchApiConfig = {
  base_url: string;
  api_key: string;
  use_proxy: boolean;
  proxy_url?: string;
  api_format?: string;
  endpoints: Partial<Record<"image_search" | "web_search", string>>;
};

export type CapabilityRouteDetail = {
  capability: CapabilityKey;
  provider_key: string;
  model: string;
  thinking_enabled: boolean;
};

export type SystemSettings = {
  provider_mapping: Record<string, ProviderConfig>;
  search_api_mapping: Record<string, SearchApiConfig>;
  common_provider: string;
  common_model: string;
  embedding_provider: string;
  embedding_model?: string;
  rerank_provider: string;
  rerank_model?: string;
  image_provider: string;
  image_model?: string;
  image_search_api: string;
  t2_vector_namespace: string;
  proxy_url: string;
  vector_dimension: number;
  memory_short_term_batch_size: number;
  memory_short_term_min_messages: number;
  memory_short_term_retention_hours: number;
  memory_promotion_threshold: number;
  memory_diary_hour: number;
  memory_diary_minute: number;
  push_preview_level: PushPreviewLevel;
  desktop_online_suppresses_mobile: boolean;
  proactive_enabled: boolean;
  event_driven_proactive_enabled: boolean;
  daily_event_limit: number;
  capability_routes?: CapabilityRouteDetail[];
};

export type AccountNotificationSettings = Pick<SystemSettings, "push_preview_level" | "desktop_online_suppresses_mobile">;
