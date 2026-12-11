import { useCallback, useState } from "react";

/** 提示条语气：info 为普通操作反馈，error 为失败反馈（T2Toast 显示 ERROR 标签）。 */
export type T2NoticeTone = "info" | "error";

export type T2NoticeState = { message: string; tone: T2NoticeTone; detail?: string };

const EMPTY_NOTICE: T2NoticeState = { message: "", tone: "info" };

/**
 * 页面级提示条状态：把文案和语气放在一起，避免错误提示被渲染成普通 OK。
 * 用法：`const { notice, showNotice, showError, pushNotice, clearNotice } = useT2Notice();`
 * 然后 `<T2Toast message={notice.message} detail={notice.detail} tone={notice.tone} onDismiss={clearNotice} />`。
 */
export function useT2Notice() {
  const [notice, setNoticeState] = useState<T2NoticeState>(EMPTY_NOTICE);

  /** 显示普通操作反馈。 */
  const showNotice = useCallback((message: string) => setNoticeState({ message, tone: "info" }), []);
  /** 显示失败反馈；可选传入安全诊断详情（仅在设置开启「展开错误详情」时显示）。 */
  const showError = useCallback((message: string, detail?: string) => setNoticeState({ message, tone: "error", detail }), []);
  /** 按传入语气显示，供子组件的 onNotice(message, tone) 回调直接使用。 */
  const pushNotice = useCallback((message: string, tone: T2NoticeTone = "info", detail?: string) => setNoticeState({ message, tone, detail }), []);
  /** 收起提示条。 */
  const clearNotice = useCallback(() => setNoticeState(EMPTY_NOTICE), []);

  return { notice, showNotice, showError, pushNotice, clearNotice };
}
