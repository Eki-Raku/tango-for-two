/**
 * 记忆关系图谱画布入口组件。
 *
 * 职责：作为对外的唯一导出入口，组合 useMemoryGraphCanvasController 控制器与
 *       MemoryGraphCanvasView 视图；共享类型/工具与控制器实现已分别迁出到
 *       memoryGraphCanvasShared 与 useMemoryGraphCanvasController，本文件不再内联。
 *
 * 边界：本文件只做组合，不含业务状态与渲染细节。
 *
 * 依赖方向：本文件 import 运行时 useMemoryGraphCanvasController（新模块）与
 *           MemoryGraphCanvasView（视图模块），并以 type 形式 re-export 视图作用域类型、
 *           re-export 被外部契约测试直接引用的 handleMemoryNodeKeyboardActivation，
 *           不反向引入运行时代码形成环。
 */

import { MemoryGraphCanvasView } from "./MemoryGraphCanvasView";
import { useMemoryGraphCanvasController } from "./useMemoryGraphCanvasController";
import type { MemoryGraphCanvasProps } from "./memoryGraphCanvasShared";

export type MemoryGraphCanvasViewScope = ReturnType<typeof useMemoryGraphCanvasController>;

export { handleMemoryNodeKeyboardActivation } from "./memoryGraphCanvasShared";

export function MemoryGraphCanvas(props: MemoryGraphCanvasProps) {
  return <MemoryGraphCanvasView scope={useMemoryGraphCanvasController(props)} />;
}
