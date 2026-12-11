import { type ReactNode, useState } from "react";
import { useAuthenticatedAssetUrl } from "~/lib/private-assets";
import { useAuthStore } from "~/stores/authStore";

type RoleAvatarMediaProps = {
  assetReference: string | null | undefined;
  backendPath: string;
  alt: string;
  roleId: number;
  className: string;
  fallback: ReactNode;
  draggable?: boolean;
};

function assetHost(src: string) {
  if (!/^https?:\/\//i.test(src)) return "relative";
  try {
    return new URL(src).host;
  } catch {
    return "invalid";
  }
}

function avatarProbe(event: "loaded" | "failed", roleId: number, src: string) {
  if (!import.meta.env.DEV) return;
  console.debug(
    `[t2-avatar] ${event} ${JSON.stringify({ role_id: roleId, asset_host: assetHost(src) })}`,
  );
}

export function RoleAvatarMedia({
  assetReference,
  backendPath,
  alt,
  roleId,
  className,
  fallback,
  draggable,
}: RoleAvatarMediaProps) {
  const accountId = useAuthStore(state => state.user?.user_id);
  const src = useAuthenticatedAssetUrl(assetReference, backendPath, accountId);
  const [failedSrc, setFailedSrc] = useState("");

  if (!src || failedSrc === src) {
    return <>{fallback}</>;
  }

  return (
    <img
      src={src}
      alt={alt}
      className={className}
      draggable={draggable}
      onLoad={() => avatarProbe("loaded", roleId, src)}
      onError={() => {
        avatarProbe("failed", roleId, src);
        setFailedSrc(src);
      }}
    />
  );
}
