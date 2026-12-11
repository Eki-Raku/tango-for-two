
import {
  AUTH_SESSION_CHANGED_EVENT,
  getStoredAuthTokens,
} from "../lib/auth-tokens";
import { getRuntimeConfig, isClient } from "../lib/runtime-config";

// 请求状态类型
export type RequestStatus = "idle" | "loading" | "success" | "error";

// 通用错误类型
export interface StoreError {
  message: string;
  code?: string;
  timestamp: number;
}

// 缓存条目类型
export interface CacheEntry<T> {
  data: T;
  timestamp: number;
  ttl: number;
}

// 请求去重控制器
export class RequestDeduplicator {
  private controllers = new Map<string, AbortController>();

  create(key: string): AbortController {
    // 取消之前的请求
    this.cancel(key);
    const controller = new AbortController();
    this.controllers.set(key, controller);
    return controller;
  }

  cancel(key: string): void {
    const controller = this.controllers.get(key);
    if (controller) {
      controller.abort();
      this.controllers.delete(key);
    }
  }

  release(key: string, controller?: AbortController): void {
    const current = this.controllers.get(key);
    if (!current) return;
    if (controller && current !== controller) return;
    this.controllers.delete(key);
  }

  cancelAll(): void {
    this.controllers.forEach((controller) => controller.abort());
    this.controllers.clear();
  }

  has(key: string): boolean {
    return this.controllers.has(key);
  }
}

// 缓存管理器
export class CacheManager {
  private cache = new Map<string, CacheEntry<unknown>>();
  private defaultTTL = 5 * 60 * 1000; // 默认5分钟

  get<T>(key: string): T | undefined {
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    
    // 检查是否过期
    if (Date.now() - entry.timestamp > entry.ttl) {
      this.cache.delete(key);
      return undefined;
    }
    
    return entry.data as T;
  }

  set<T>(key: string, data: T, ttl?: number): void {
    this.cache.set(key, {
      data,
      timestamp: Date.now(),
      ttl: ttl ?? this.defaultTTL,
    });
  }

  invalidate(keyPattern: RegExp | string): void {
    if (typeof keyPattern === "string") {
      this.cache.delete(keyPattern);
    } else {
      for (const key of this.cache.keys()) {
        if (keyPattern.test(key)) {
          this.cache.delete(key);
        }
      }
    }
  }

  clear(): void {
    this.cache.clear();
  }
}

export const DASHBOARD_CACHE_TTL_MS = 10 * 60 * 1000;
export const dashboardCache = new CacheManager();
export type DashboardCacheScope = {
  backendPath?: string;
  sessionId?: string;
};

export const dashboardCacheKey = (
  roleId: number,
  scope: DashboardCacheScope = {},
) => {
  const backendPath = String(scope.backendPath ?? getRuntimeConfig().backendPath).trim() || "default";
  const sessionId = String(scope.sessionId ?? getStoredAuthTokens().sessionId).trim() || "anonymous";
  return `dashboard:${encodeURIComponent(backendPath)}:${encodeURIComponent(sessionId)}:${roleId}`;
};

if (isClient() && typeof window.addEventListener === "function") {
  window.addEventListener(AUTH_SESSION_CHANGED_EVENT, () => {
    dashboardCache.clear();
  });
}

// 乐观更新工具
export interface OptimisticUpdate<T> {
  id: string;
  original: T;
  optimistic: T;
  timestamp: number;
}

export class OptimisticUpdateManager<T> {
  private updates = new Map<string, OptimisticUpdate<T>>();

  apply(id: string, original: T, optimistic: T): void {
    this.updates.set(id, {
      id,
      original,
      optimistic,
      timestamp: Date.now(),
    });
  }

  confirm(id: string): void {
    this.updates.delete(id);
  }

  rollback(id: string): T | undefined {
    const update = this.updates.get(id);
    if (update) {
      this.updates.delete(id);
      return update.original;
    }
    return undefined;
  }
}
