import { calendarDate } from "~/lib/civil-date";
import { create } from "zustand";
import { devtools } from "zustand/middleware";
import { memoryApi, type DiaryReader } from "~/lib/api";
import { errorUserMessage } from "~/lib/api-error";
import { currentMemoryScopeKey } from "./memoryStore";
import { useChatStore } from "./chatStore";
import { RequestDeduplicator, type StoreError } from "./utils";

export type DiaryReadOptions = { month?: string; date?: string };
export interface DiaryState {
  reader: DiaryReader | null;
  selectedDate: string;
  monthAnchor: Date;
  loadedRoleId: number | null;
  requestedRoleId: number | null;
  loadedScopeKey: string | null;
  requestedScopeKey: string | null;
  loading: boolean;
  refreshing: boolean;
  generating: boolean;
  error: StoreError | null;
  notice: string;
  loadDiaries: (roleId: number, preserveNotice?: boolean, options?: DiaryReadOptions) => Promise<void>;
  generateDiary: (roleId: number, companionName: string, targetDate: string, options?: { force?: boolean; enhanced?: boolean }) => Promise<void>;
  selectDate: (date: string) => void;
  setMonthAnchor: (month: Date) => void;
  clearError: () => void;
  clearNotice: () => void;
  invalidateCache: () => void;
}

const requests = new RequestDeduplicator();
const monthKey = (month: Date) => `${String(month.getFullYear()).padStart(4, "0")}-${String(month.getMonth() + 1).padStart(2, "0")}`;
const monthDate = (month: string) => calendarDate(`${month}-01`);

function rebuildNotice(result: { status: string; date?: string; reason?: string }, target: string): string {
  if (result.status === "completed") return `已重新整理 ${result.date || target} 的日记。`;
  if (result.reason === "insufficient_history") return `${target} 当前可用的记录不足，尚未重新整理。`;
  if (result.reason === "pending_receipt") return "正在核对上一次日记整理的结果。";
  if (result.reason === "waiting_for_chat") return "等这一天尚未完成的聊天结束后再整理。";
  if (result.reason === "already_generated") return `${target} 已有有效日记，已重新读取。`;
  if (["source_changed_or_suppressed", "source_corrected_during_generation"].includes(result.reason || ""))
    return "整理期间来源已变化，本次内容未保存。请核对记忆后再尝试。";
  if (["timeline_work_busy", "timeline_work_stale"].includes(result.reason || ""))
    return "当前有其他整理或角色状态已变化，本次未完成，请稍后再尝试。";
  return `${target} 尚未重新整理完成，请稍后再尝试。`;
}

export const useDiaryStore = create<DiaryState>()(devtools((set, get) => ({
  reader: null, selectedDate: "", monthAnchor: new Date(), loadedRoleId: null, requestedRoleId: null,
  loadedScopeKey: null, requestedScopeKey: null, loading: false, refreshing: false,
  generating: false, error: null, notice: "",

  loadDiaries: async (roleId, preserveNotice = false, options = {}) => {
    const scope = currentMemoryScopeKey(roleId);
    const sameScope = get().loadedScopeKey === scope;
    const date = options.date ?? (sameScope ? get().selectedDate || undefined : undefined);
    const month = options.month ?? (options.date ? options.date.slice(0, 7) : sameScope ? monthKey(get().monthAnchor) : undefined);
    const controller = requests.create("reader");
    set({ requestedRoleId: roleId, requestedScopeKey: scope, loading: !sameScope || !get().reader,
      refreshing: sameScope && Boolean(get().reader), error: null,
      ...(sameScope ? {} : { reader: null, selectedDate: "", loadedRoleId: null, loadedScopeKey: null, generating: false }),
      ...(date ? { selectedDate: date } : {}), ...(month ? { monthAnchor: monthDate(month) } : {}),
      ...(preserveNotice && sameScope ? {} : { notice: "" }) });
    const current = () => !controller.signal.aborted && get().requestedScopeKey === scope && currentMemoryScopeKey(roleId) === scope;
    try {
      const reader = await memoryApi.fetchDiaryReader(roleId, { month, date, signal: controller.signal });
      if (!current()) return;
      const expectedLineage = useChatStore.getState().conversationScopeByRoleId[roleId]?.lineageId;
      if (reader.role_id !== roleId || (expectedLineage && reader.lineage_id !== expectedLineage))
        throw new Error("角色状态已变化，请重新读取日记。");
      set({ reader, loadedRoleId: roleId, loadedScopeKey: scope, selectedDate: reader.selected_date,
        monthAnchor: monthDate(reader.month), loading: false, refreshing: false, error: null });
    } catch (reason) {
      if (current()) set({ loading: false, refreshing: false,
        error: { message: errorUserMessage(reason, "日记读取失败，请重试。"), timestamp: Date.now() } });
    } finally {
      requests.release("reader", controller);
    }
  },

  generateDiary: async (roleId, companionName, targetDate, { force = false, enhanced = false } = {}) => {
    const state = get(), scope = currentMemoryScopeKey(roleId);
    const context = state.reader?.diary_context;
    if (state.generating || state.loadedScopeKey !== scope || state.requestedScopeKey !== scope || !context
      || state.reader?.selected_date !== targetDate || state.reader.selected_entry
      || targetDate >= context.local_date) return;
    set({ generating: true, error: null, notice: "" });
    const current = () => get().requestedScopeKey === scope && currentMemoryScopeKey(roleId) === scope;
    try {
      const result = await memoryApi.generateDiary(roleId, companionName, force, undefined, targetDate, enhanced);
      if (!current()) return;
      set({ notice: rebuildNotice(result, targetDate) });
      await get().loadDiaries(roleId, true);
    } catch (reason) {
      if (!current()) return;
      const message = `日记重新整理失败：${errorUserMessage(reason, "请稍后再试")}`;
      set({ error: { message, timestamp: Date.now() }, notice: message });
    } finally {
      if (current()) set({ generating: false });
    }
  },

  selectDate: date => {
    const roleId = get().requestedRoleId;
    if (roleId) void get().loadDiaries(roleId, false, { date });
  },
  setMonthAnchor: month => {
    const roleId = get().requestedRoleId;
    if (roleId) void get().loadDiaries(roleId, false, { month: monthKey(month) });
  },
  clearError: () => set({ error: null }),
  clearNotice: () => set({ notice: "" }),
  invalidateCache: () => requests.cancelAll(),
}), { name: "diary-store" }));

export const selectSelectedDate = (state: DiaryState) => state.selectedDate;
export const selectDiaryLoading = (state: DiaryState) => state.loading;
