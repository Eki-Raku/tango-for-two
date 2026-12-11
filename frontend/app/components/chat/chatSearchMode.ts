import { create } from "zustand";

/** 聊天内查找的开关、高亮关键字和当前命中；只服务当前聊天页，不持久化。 */
type ChatSearchMode = {
  active: boolean;
  query: string;
  currentId: number | null;
  open: () => void;
  close: () => void;
  setHighlight: (query: string, currentId: number | null) => void;
};

export const useChatSearchMode = create<ChatSearchMode>(set => ({
  active: false,
  query: "",
  currentId: null,
  open: () => set({ active: true }),
  close: () => set({ active: false, query: "", currentId: null }),
  setHighlight: (query, currentId) => set({ query, currentId }),
}));
