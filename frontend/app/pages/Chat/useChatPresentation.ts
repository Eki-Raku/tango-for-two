import { useAuthenticatedAssetUrl } from "~/lib/private-assets";
import { selectRoleImageSource } from "~/lib/role-image-source";
import {
  selectRelationshipEmotionForScope,
  type RelationshipEmotionState,
} from "~/lib/relationship-emotion-scope";
import type { RoleDetail } from "~/lib/api";

type ChatPresentationOptions = {
  accountId: string;
  backendPath: string;
  emotionScopeKey: string;
  emotionState: RelationshipEmotionState;
  roleDetail: RoleDetail | null;
  roleId: number;
  roleName: string;
  userAvatarUrl?: string | null;
};

export function useChatPresentation(options: ChatPresentationOptions) {
  const userAvatarUrl = useAuthenticatedAssetUrl(
    options.userAvatarUrl,
    options.backendPath,
    options.accountId,
  );
  const roleAvatarUrl = useAuthenticatedAssetUrl(
    selectRoleImageSource(options, options.roleDetail),
    options.backendPath,
    options.accountId,
  );
  const emotion = selectRelationshipEmotionForScope(options.emotionState, options.emotionScopeKey);
  return {
    atmosphereClass: emotion.valence > 0.6
      ? "atmosphere-warm"
      : emotion.valence < -0.3 ? "atmosphere-cool" : "atmosphere-neutral",
    roleAvatarUrl,
    roleDisplayName: options.roleName || "对方",
    userAvatarUrl,
    vignetteClass: emotion.trust < 0.4 ? "vignette" : "vignette-subtle",
  };
}
