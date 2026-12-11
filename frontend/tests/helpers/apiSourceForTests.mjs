// 测试专用：读取 lib/api/ 全部领域模块并拼接为单一源码文本。
// api.ts 拆分为 lib/api/*.ts 后，源码契约测试统一通过本助手获取完整 API 源码面。
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const apiRoot = join(dirname(fileURLToPath(import.meta.url)), "../../app/lib/api");

export const readApiSource = () =>
  readdirSync(apiRoot)
    .filter((file) => file.endsWith(".ts"))
    .sort()
    .map((file) => readFileSync(join(apiRoot, file), "utf8"))
    .join("\n");
