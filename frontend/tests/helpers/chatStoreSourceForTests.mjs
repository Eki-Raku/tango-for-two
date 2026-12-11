// 测试专用：读取 chatStore.ts 与 stores/chat/ 抽取模块并拼接为单一源码文本。
// chatStore 纯助手拆分到 stores/chat/*.ts 后，源码契约测试统一通过本助手获取完整源码面。
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readSourceFamily } from "./readSourceFamily.mjs";

const storesRoot = join(dirname(fileURLToPath(import.meta.url)), "../../app/stores");

export const readChatStoreSource = () => {
  const parts = [readSourceFamily(join(storesRoot, "chatStore.ts"))];
  const chatDir = join(storesRoot, "chat");
  for (const file of readdirSync(chatDir).filter((name) => name.endsWith(".ts")).sort()) {
    parts.push(readSourceFamily(join(chatDir, file)));
  }
  return parts.join("\n");
};
