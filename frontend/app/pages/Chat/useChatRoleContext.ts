import { useCurrentRoleDetail } from "~/hooks/useCurrentRoleDetail";
import type { useChatLifeSnapshot } from "./useChatLifeSnapshot";
import { useOutletContext } from "react-router";

type ChatRoleContextOptions = {
  accountId: string;
  backendPath: string;
  remoteReady: boolean;
  roleId: number;
};

export function useChatRoleContext(options: ChatRoleContextOptions) {
  const roleDetail = useCurrentRoleDetail(options);
  const life = useOutletContext<ReturnType<typeof useChatLifeSnapshot>>();
  return { ...life, roleDetail };
}
