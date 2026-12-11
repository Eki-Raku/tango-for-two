// 真实登录信封/表单/hook/store 发码；仅 API 响应由内存控制，禁止外部 I/O。
import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryRouter, Outlet, RouterProvider, useLocation } from "react-router";
import LandingHome from "../app/pages/LandingHome/LandingHome";
import Login from "../app/pages/Login/Login";
import Register from "../app/pages/Register/Register";
import { useAuthStore } from "../app/stores/authStore";
import { setStoredAuthTokens } from "../app/lib/auth-tokens";
import { useNativeEntryNavigation } from "../app/realtime/useNativeEntryNavigation";
import { loadRuntimeConfig, getRuntimeConfig } from "../app/lib/runtime-config";
import { ApiError } from "../app/lib/api-error";
import { authApi } from "../app/lib/api";
import "../app/app.css";

await loadRuntimeConfig();
const sends: { target: string; channel: string; purpose: string; resolve: (value: any) => void; reject: (error: Error) => void }[] = [];
const submissions: { target: string }[] = [];
const login = useAuthStore.getState().login;
const logins: { reject: (error: Error) => void }[] = [];
authApi.sendCode = async (target, channel, purpose) => new Promise((resolve, reject) => sends.push({ target, channel, purpose, resolve, reject }));
authApi.login = async () => new Promise((_resolve, reject) => logins.push({ reject }));
useAuthStore.setState({ user: null, hydrated: true, isAuthenticated: false, status: "anonymous", hydrate: async () => {},
  login: async payload => { submissions.push(payload); },
  register: async payload => { submissions.push(payload); return { registration_status: "registered" }; },
});
let remount = () => {};
const navigationCommits: { action: string; path: string }[] = [];
const authScope = {
  sends: () => sends.map(({ target, channel, purpose }) => ({ target, channel, purpose })),
  finish: (index: number, errorCode?: string, cooldown = 60) => {
    const ticket = sends[index];
    if (errorCode) ticket.reject(new ApiError({ errorCode, httpStatus: 400, userMessage: "合成发码失败" }));
    else ticket.resolve({ target: ticket.target.toUpperCase(), channel: ticket.channel, purpose: ticket.purpose, cooldown_seconds: cooldown });
  },
  submissions: () => submissions, remount: () => remount(),
  changeOwner: () => useAuthStore.setState({ user: { user_id: "synthetic-other", user_name: "合成账号" } as never }),
  beginLogin: () => { void login({ target: "current@synthetic.invalid", channel: "email", code: "123456" }).catch(() => {}); },
  finishLogin: () => logins.at(-1)!.reject(new ApiError({ errorCode: "AUTH-1001", httpStatus: 400, userMessage: "当前登录失败" })),
  loginCount: () => logins.length,
  state: () => ({ status: useAuthStore.getState().status, error: useAuthStore.getState().error }),
  beginHydration: () => useAuthStore.setState({ status: "hydrating", error: null }),
  finishAuth: () => useAuthStore.setState({ status: "authenticated", hydrated: true, isAuthenticated: true }),
  navigationCommits: () => navigationCommits,
  signInNative: () => {
    setStoredAuthTokens({ sessionId: "fixture-session" }, getRuntimeConfig().backendPath);
    useAuthStore.setState({ hydrated: true, isAuthenticated: true, status: "authenticated",
      user: { user_id: "fixture-account", account_status: "active", is_active: true } as never });
  },
};
declare global {
  interface Window { authScope: typeof authScope }
}
window.authScope = authScope;
function NotificationEntry() {
  useNativeEntryNavigation();
  return <Outlet />;
}
function Destination() {
  const { pathname, state } = useLocation();
  return <div data-testid="auth-destination" data-notification-round={state?.nativeNotificationTarget?.roundKey}>{pathname}</div>;
}
function Fixture() {
  const [generation, setGeneration] = useState(0);
  remount = () => setGeneration(value => value + 1);
  const route = new URLSearchParams(location.search).get("entry") || "/login";
  const router = useMemo(() => {
    const next = createMemoryRouter([{ element: <NotificationEntry />, children: [
      { path: "/", element: <LandingHome /> },
      { path: "/login", element: <Login /> },
      { path: "/register", element: <Register /> },
      { path: "*", element: <Destination /> },
    ]}], { initialEntries: [{ pathname: route, search: location.search.includes("ceremony=1") ? "?ceremony=1" : "", state: { from: "/roles" } }] });
    let previous = next.state.location.key;
    next.subscribe(({ location, historyAction }) => {
      if (location.key === previous) return;
      previous = location.key;
      navigationCommits.push({ action: historyAction, path: location.pathname });
    });
    return next;
  }, [generation, route]);
  return <div data-test-generation={generation}><RouterProvider key={generation} router={router} /></div>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
