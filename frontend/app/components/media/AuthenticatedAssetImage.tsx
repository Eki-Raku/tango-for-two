import type { ImgHTMLAttributes } from "react";

import { useAuthenticatedAssetUrl } from "~/lib/private-assets";
import { selectAuthUser, useAuthStore } from "~/stores";

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, "src"> & {
  assetUrl: string | null | undefined;
  backendPath: string;
  sessionKey?: string;
};

/**
 * 账户私有图片：带 Bearer 拉取后以 blob URL 显示，会话键默认取当前用户。
 */
export function AuthenticatedAssetImage({
  assetUrl,
  backendPath,
  sessionKey,
  ...props
}: Props) {
  const authUser = useAuthStore(selectAuthUser);
  const src = useAuthenticatedAssetUrl(assetUrl, backendPath, sessionKey || authUser?.user_id || "");
  return <img {...props} src={src || undefined} />;
}
