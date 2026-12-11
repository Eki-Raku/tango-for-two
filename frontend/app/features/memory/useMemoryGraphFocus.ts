import { useLayoutEffect, useRef, type RefObject } from "react";

type FocusScope = {
  selectedId: number | null;
  editing: boolean;
  visible: boolean;
  stageRef: RefObject<HTMLDivElement | null>;
  popoverRef: RefObject<HTMLDivElement | null>;
  restoreOnClose?: boolean;
};

type FocusState = Pick<FocusScope, "selectedId" | "editing" | "visible">;
type FocusTarget = { kind: "node"; id: number } | { kind: "title" | "edit-trigger" | "close-detail" } | null;

/** 根据详情状态变化决定恢复到哪个逻辑焦点。 */
export function resolveMemoryGraphFocusTarget(previous: FocusState, current: FocusState): FocusTarget {
  if (current.selectedId === null && previous.selectedId !== null) {
    return { kind: "node", id: previous.selectedId };
  }
  if (!current.visible || current.selectedId === null) return null;
  if (current.editing && !previous.editing) return { kind: "title" };
  if (!current.editing && previous.editing) return { kind: "edit-trigger" };
  if (current.selectedId !== previous.selectedId) return { kind: "close-detail" };
  return null;
}

/** 编辑切换后恢复逻辑焦点；模态详情关闭时由 Sheet 的焦点回调处理。 */
export function useMemoryGraphFocus({ selectedId, editing, visible, stageRef, popoverRef, restoreOnClose = true }: FocusScope) {
  const previous = useRef({ selectedId: null as number | null, editing: false, visible: false });

  useLayoutEffect(() => {
    const current = { selectedId, editing, visible };
    const target = resolveMemoryGraphFocusTarget(previous.current, current);
    if (target?.kind === "node" && restoreOnClose) {
      const node = stageRef.current?.querySelector<SVGGElement>(`[data-node-id="${target.id}"]`);
      (node || stageRef.current)?.focus({ preventScroll: true });
    } else if (target?.kind === "title") {
      popoverRef.current?.querySelector<HTMLInputElement>('[data-memory-summary-editor]')?.focus({ preventScroll: true });
    } else if (target?.kind === "edit-trigger") {
      popoverRef.current?.querySelector<HTMLButtonElement>("[data-memory-edit-trigger]")?.focus({ preventScroll: true });
    } else if (target?.kind === "close-detail") {
      popoverRef.current?.querySelector<HTMLButtonElement>('[aria-label="关闭记忆详情"]')?.focus({ preventScroll: true });
    }
    if (visible || selectedId === null) previous.current = current;
  }, [selectedId, editing, visible, stageRef, popoverRef, restoreOnClose]);
}
