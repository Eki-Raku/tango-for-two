// API 客户端聚合入口。实现已按域拆分至 ./api/ 目录，本文件仅做兼容再导出，
// 既有 `from "~/lib/api"` 导入点与运行时 `import("../lib/api.ts")` 均不变。
export * from "./api/core";
export * from "./api/auth";
export * from "./api/chat";
export * from "./api/schedule";
export * from "./api/memory";
export * from "./api/role";
export * from "./api/user-stickers";
export * from "./api/proactive";
export * from "./api/settings";
export * from "./api/system";
export * from "./api/character";
export * from "./api/aggregate";
export * from "./api/features";
export * from "./api/tasks";
export * from "./api/relationship-lifecycle";
export * from "./api/push";
export { httpTransport, TauriIpcTransport, type Transport } from "./api/transport";
