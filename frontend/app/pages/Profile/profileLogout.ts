import { errorUserMessage } from "~/lib/api-error";


export type ProfileLogoutScope = "current" | "all";

type ProfileLogoutOptions = {
  scope: ProfileLogoutScope;
  logout: (scope: ProfileLogoutScope) => Promise<void>;
  navigate: (to: string, options: { replace: boolean }) => void;
  setNotice: (message: string) => void;
};


export async function performProfileLogout({
  scope,
  logout,
  navigate,
  setNotice,
}: ProfileLogoutOptions): Promise<boolean> {
  try {
    await logout(scope);
    navigate("/login", { replace: true });
    return true;
  } catch (error) {
    setNotice(errorUserMessage(error, "退出失败"));
    return false;
  }
}
