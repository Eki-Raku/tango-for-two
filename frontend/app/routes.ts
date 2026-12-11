import { type RouteConfig, index, layout, route } from "@react-router/dev/routes";

const gameRoutes = [
  index("pages/LandingHome/LandingHome.tsx", { id: "landing-home" }),
  route("login", "pages/Login/Login.tsx"),
  route("register", "pages/Register/Register.tsx"),
  route("*", "pages/NotFound/NotFound.tsx"),
  layout("components/layout/MainLayout.tsx", [
    route("chat/online/:onlineRoleId", "pages/OnlineGame/OnlineChatRoute.tsx"),
    ...(process.env.NODE_ENV === "development"
      ? [route("online", "pages/OnlineGame/OnlineGame.tsx")] : []),
    route("chat", "pages/Chat/Chat.tsx"),
    route("schedule", "pages/TodaySchedule/TodaySchedule.tsx"),
    route("memory", "pages/Memory/Memory.tsx"),
    route("diary", "pages/Diary/Diary.tsx"),
    route("roles", "pages/Roles/Roles.tsx"),
    route("roles/:id/edit", "pages/RoleEdit/RoleEdit.tsx"),
    route("workshop", "pages/Workshop/Workshop.tsx", { id: "workshop" }),
    route("profile", "pages/Profile/Profile.tsx"),
    route("tasks", "pages/Tasks/Tasks.tsx"),
    route("capabilities", "pages/Capabilities/Capabilities.tsx"),
    route("capabilities/:id", "pages/Capabilities/Capabilities.tsx", { id: "role-capabilities" }),
    route("settings", "pages/Settings/Settings.tsx"),
  ]),
] satisfies RouteConfig;

export default gameRoutes;
