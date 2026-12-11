import { request, requestForm, type SessionBoundRequestOptions } from "./core";

export type UserSticker = {
  id: number;
  asset_url: string;
  label: string;
  mime_type: string;
  size_bytes: number;
  library_scope: "account";
};

export const userStickerApi = {
  list(backendPath?: string, scope?: SessionBoundRequestOptions) {
    return request<UserSticker[]>("/user/stickers", { method: "GET", backendPath, ...scope });
  },
  upload(file: File, backendPath?: string) {
    const form = new FormData();
    form.append("sticker", file);
    return requestForm<UserSticker>("/user/stickers", form, { method: "POST", backendPath });
  },
  rename(id: number, label: string, backendPath?: string) {
    return request<UserSticker>(`/user/stickers/${id}`, {
      method: "PUT", backendPath, body: { label },
    });
  },
  remove(id: number, backendPath?: string) {
    return request<null>(`/user/stickers/${id}`, { method: "DELETE", backendPath });
  },
};

export type ChatPhoto = Omit<UserSticker, "library_scope"> & { library_scope: "photo"; photos?: Pick<UserSticker, "asset_url" | "mime_type">[]; caption?: string };
export type ChatImage = UserSticker | ChatPhoto;

export const chatPhotoApi = {
  upload(file: File, roleId: number, backendPath?: string) {
    const form = new FormData();
    form.append("photo", file);
    form.append("role_id", String(roleId));
    return requestForm<ChatPhoto>("/chat/photos", form, { method: "POST", backendPath });
  },
};
