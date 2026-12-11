import {
  ArrowUpRight,
  BookOpen,
  CalendarDays,
  ListTodo,
  MessageCircle,
  Monitor,
  Moon,
  MoreHorizontal,
  Network,
  Settings2,
  Sun,
  UserRound,
  Users,
  WandSparkles,
} from "lucide-react";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { T2Popover, T2PopoverContent, T2PopoverTrigger } from "~/components/ui/t2-popover";
import { T2Button } from "~/components/ui/t2-button";
import { GuideMenuEntry } from "~/features/onboarding/GuideViews";
import { useAccess } from "~/features/access/AccessProvider";
import { useSceneCut } from "~/components/transition/SceneCut";
import { localGameReadsEnabled } from "~/lib/api/transport";
import {
  applyTheme,
  getRuntimeConfig,
  resolveTheme,
  type ThemePreference,
} from "~/lib/runtime-config";

const destinations = [
  { path: "/chat", label: "聊天", detail: "继续对话", icon: MessageCircle },
  { path: "/schedule", label: "近况与日程", detail: "查看角色的生活", icon: CalendarDays },
  { path: "/memory", label: "记忆与日记", detail: "查看与管理记录", icon: Network },
  { path: "/roles", label: "角色", detail: "切换或编辑角色", icon: Users },
  { path: "/capabilities", label: "能力", detail: "陪伴方式与用量", icon: WandSparkles },
  { path: "/tasks", label: "任务", detail: "查看处理进度", icon: ListTodo },
  { path: "/settings", label: "设置", detail: "外观与应用偏好", icon: Settings2 },
  { path: "/profile", label: "账号", detail: "个人资料", icon: UserRound },
];

const coreRailEntries = [
  { path: "/chat", label: "联络", shortLabel: "联络", icon: MessageCircle },
  { path: "/schedule", label: "近况与日程", shortLabel: "日程", icon: CalendarDays },
  { path: "/memory", label: "记忆与日记", shortLabel: "记忆", icon: BookOpen },
  { path: "/capabilities", label: "能力", shortLabel: "能力", icon: WandSparkles },
] as const;

function useOpenDestination(onAfterNavigate?: () => void) {
  const { cutTo } = useSceneCut();
  return (event: MouseEvent<HTMLAnchorElement>, path: string) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    onAfterNavigate?.();
    cutTo(path);
  };
}

function isRouteActive(pathname: string, path: string) {
  return (
    (path === "/memory" && pathname === "/diary") ||
    (path === "/chat" && pathname === "/") ||
    pathname === path ||
    pathname.startsWith(`${path}/`)
  );
}

function resolveCoreEntries(canVisit: (path: string) => boolean) {
  return coreRailEntries
    .map((item) =>
      item.path === "/memory" && !canVisit("/memory")
        ? { ...item, path: "/diary", label: "日记", shortLabel: "日记" }
        : item,
    )
    .filter((item) => canVisit(item.path));
}

const QUICK_THEME_OPTIONS = [
  { value: "light", label: "浅色", nextLabel: "深色", icon: Sun },
  { value: "dark", label: "深色", nextLabel: "跟随系统", icon: Moon },
  { value: "system", label: "系统", nextLabel: "浅色", icon: Monitor },
] as const;

function RailThemeToggle({ showText = false }: { showText?: boolean }) {
  const [theme, setTheme] = useState<ThemePreference>(() => getRuntimeConfig().theme);
  useEffect(() => {
    const sync = () => setTheme(getRuntimeConfig().theme);
    window.addEventListener("app-config-changed", sync);
    return () => window.removeEventListener("app-config-changed", sync);
  }, []);
  const resolvedDark = resolveTheme(theme) === "dark";
  if (showText) {
    return (
      <div className="companion-menu-theme-group" role="group" aria-label="明暗模式">
        {QUICK_THEME_OPTIONS.map((option) => {
          const Icon = option.icon;
          const active = theme === option.value;
          return (
            <T2Button
              key={option.value}
              type="button"
              variant="ghost"
              size={null}
              aria-pressed={active}
              data-active={active ? "true" : undefined}
              onClick={() => applyTheme(option.value, { animate: false })}
              className="companion-menu-theme"
            >
              <Icon className="size-[15px]" aria-hidden="true" />
              <span>{option.label}</span>
            </T2Button>
          );
        })}
      </div>
    );
  }
  const currentIndex = QUICK_THEME_OPTIONS.findIndex((option) => option.value === theme);
  const currentOption = QUICK_THEME_OPTIONS[currentIndex >= 0 ? currentIndex : 2];
  const nextOption = QUICK_THEME_OPTIONS[(currentIndex >= 0 ? currentIndex + 1 : 0) % QUICK_THEME_OPTIONS.length];
  const CurrentIcon = currentOption.icon;
  const label = `显示模式：${currentOption.label}（点击切换${nextOption.label}）`;
  return (
    <T2Button
      type="button"
      variant="ghost"
      size={null}
      aria-label={label}
      title={label}
      aria-pressed={resolvedDark}
      onClick={() => applyTheme(nextOption.value)}
      className="companion-rail-link"
    >
      <CurrentIcon className="size-[18px]" aria-hidden="true" />
      <span className="companion-rail-label">{currentOption.label}</span>
    </T2Button>
  );
}

/**
 * D2 空间导航系统：
 * - 桌面端（>=768px）：左侧 64px 精切边缘轨常驻核心四入口 + 角色/主题/设置/更多（任务与账号）；
 * - 桌面端无孤立「← 返回聊天」及黑底「空间」按钮，聊天顶部右侧仅留搜索；
 * - 移动端（<768px）：右上角保留轻量透明「更多空间」入口（次级空间 + 主题 + 引导），核心入口由底部 CompanionBottomNav 承接。
 */
export function CompanionNavigation({
  totalUnread,
  chatAction,
}: {
  totalUnread: number;
  chatAction?: ReactNode;
}) {
  const { canVisit } = useAccess();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [railMoreOpen, setRailMoreOpen] = useState(false);

  const openFromMobile = useOpenDestination(() => setMobileOpen(false));
  const openFromRail = useOpenDestination(() => setRailMoreOpen(false));

  const local = localGameReadsEnabled();
  useEffect(() => {
    setMobileOpen(false);
    setRailMoreOpen(false);
  }, [location.key]);

  const active = (path: string) => isRouteActive(location.pathname, path);
  const visibleCoreEntries = resolveCoreEntries(canVisit);

  const permittedSecondary = (paths: string[]) =>
    destinations
      .filter((item) => paths.includes(item.path))
      .filter(
        (item) =>
          canVisit(item.path) &&
          (!local || ["/roles", "/tasks", "/profile", "/settings"].includes(item.path)),
      );

  const mobileSecondaryEntries = permittedSecondary(["/roles", "/tasks", "/settings", "/profile"]);
  const railMoreEntries = permittedSecondary(["/tasks", "/profile"]);

  return (
    <>
      <div className="companion-actions">
        {chatAction}
        <T2Popover open={mobileOpen} onOpenChange={setMobileOpen}>
          <T2PopoverTrigger asChild>
            <T2Button
              variant="ghost"
              size={null}
              className="companion-menu-trigger h-11 md:hidden"
              aria-label="更多空间"
              title="更多空间"
            >
              <MoreHorizontal className="size-5" aria-hidden="true" />
            </T2Button>
          </T2PopoverTrigger>
          <T2PopoverContent
            side="bottom"
            align="end"
            className="companion-menu-panel"
            aria-label="更多空间菜单"
          >
            <div className="companion-menu-heading">
              <h2>更多空间</h2>
              <span>角色档案与偏好设置</span>
            </div>
            <div className="companion-menu-tools">
              <RailThemeToggle showText />
              <GuideMenuEntry onSelect={() => setMobileOpen(false)} />
            </div>
            <nav aria-label="次级导航" className="companion-menu-grid">
              {mobileSecondaryEntries.map(({ path, label, detail, icon: Icon }) => (
                <Link
                  key={path}
                  to={path}
                  className="companion-menu-item"
                  data-destination={path.slice(1)}
                  aria-current={active(path) ? "page" : undefined}
                  onClick={(event) => openFromMobile(event, path)}
                >
                  <span className="companion-menu-icon">
                    <Icon aria-hidden="true" />
                  </span>
                  <span>
                    <strong>{label}</strong>
                    <small>{detail}</small>
                  </span>
                  <ArrowUpRight className="companion-menu-arrow" aria-hidden="true" />
                </Link>
              ))}
            </nav>
          </T2PopoverContent>
        </T2Popover>
      </div>

      {/* D2 桌面左侧 64px 精切边缘纵轨（<768px 隐藏，由底部导航承接） */}
      <nav aria-label="主导航" className="companion-edge-rail">
        <div className="companion-rail-primary">
          {visibleCoreEntries.map(({ path, label, shortLabel, icon: Icon }) => {
            const isCurrent = active(path);
            const showUnread = path === "/chat" && totalUnread > 0;
            const accessibleLabel = showUnread ? `${label}，${totalUnread} 条未读消息` : label;
            return (
              <Link
                key={path}
                to={path}
                title={accessibleLabel}
                aria-label={accessibleLabel}
                data-destination={path.slice(1)}
                aria-current={isCurrent ? "page" : undefined}
                onClick={(event) => openFromRail(event, path)}
                className="companion-rail-link"
              >
                <Icon className="size-[18px]" aria-hidden="true" />
                <span className="companion-rail-label">{shortLabel}</span>
                {showUnread ? (
                  <span className="companion-rail-badge" aria-hidden="true">
                    {totalUnread > 99 ? "99+" : totalUnread}
                  </span>
                ) : null}
              </Link>
            );
          })}
        </div>
        <div className="companion-rail-footer">
          {canVisit("/roles") ? (
            <Link
              to="/roles"
              title="角色列表"
              aria-label="角色列表"
              data-destination="roles"
              aria-current={active("/roles") ? "page" : undefined}
              onClick={(event) => openFromRail(event, "/roles")}
              className="companion-rail-link"
            >
              <Users className="size-[18px]" aria-hidden="true" />
              <span className="companion-rail-label">角色</span>
            </Link>
          ) : null}
          <RailThemeToggle />
          {canVisit("/settings") ? (
            <Link
              to="/settings"
              title="系统设置"
              aria-label="系统设置"
              data-destination="settings"
              aria-current={active("/settings") ? "page" : undefined}
              onClick={(event) => openFromRail(event, "/settings")}
              className="companion-rail-link"
            >
              <Settings2 className="size-[18px]" aria-hidden="true" />
              <span className="companion-rail-label">设置</span>
            </Link>
          ) : null}
          <T2Popover open={railMoreOpen} onOpenChange={setRailMoreOpen}>
            <T2PopoverTrigger asChild>
              <T2Button
                type="button"
                variant="ghost"
                size={null}
                aria-label="更多入口"
                title="更多入口"
                className="companion-rail-link"
              >
                <MoreHorizontal className="size-[18px]" aria-hidden="true" />
                <span className="companion-rail-label">更多</span>
              </T2Button>
            </T2PopoverTrigger>
            <T2PopoverContent
              side="right"
              align="end"
              sideOffset={10}
              className="companion-menu-panel companion-rail-popover"
              aria-label="更多入口菜单"
            >
              <div className="companion-menu-heading">
                <h2>更多入口</h2>
                <span>后台进度、个人账号与指引</span>
              </div>
              <GuideMenuEntry onSelect={() => setRailMoreOpen(false)} />
              {railMoreEntries.length > 0 ? (
                <div className="companion-menu-grid">
                  {railMoreEntries.map(({ path, label, detail, icon: Icon }) => (
                    <Link
                      key={path}
                      to={path}
                      className="companion-menu-item"
                      data-destination={path.slice(1)}
                      aria-current={active(path) ? "page" : undefined}
                      onClick={(event) => openFromRail(event, path)}
                    >
                      <span className="companion-menu-icon">
                        <Icon aria-hidden="true" />
                      </span>
                      <span>
                        <strong>{label}</strong>
                        <small>{detail}</small>
                      </span>
                      <ArrowUpRight className="companion-menu-arrow" aria-hidden="true" />
                    </Link>
                  ))}
                </div>
              ) : null}
            </T2PopoverContent>
          </T2Popover>
        </div>
      </nav>
    </>
  );
}

/** 窄屏（<768px）底部 4 入口主导航；键盘高度缩小时在 CSS 中自动收起，不遮挡输入框。 */
export function CompanionBottomNav({ totalUnread }: { totalUnread: number }) {
  const { canVisit } = useAccess();
  const location = useLocation();
  const openPage = useOpenDestination();
  const visibleCoreEntries = resolveCoreEntries(canVisit);
  const active = (path: string) => isRouteActive(location.pathname, path);

  if (visibleCoreEntries.length === 0) return null;

  return (
    <nav aria-label="主导航" className="companion-bottom-nav">
      {visibleCoreEntries.map(({ path, label, shortLabel, icon: Icon }) => {
        const isCurrent = active(path);
        const showUnread = path === "/chat" && totalUnread > 0;
        const accessibleLabel = showUnread ? `${label}，${totalUnread} 条未读消息` : label;
        return (
          <Link
            key={path}
            to={path}
            aria-label={accessibleLabel}
            data-destination={path.slice(1)}
            aria-current={isCurrent ? "page" : undefined}
            onClick={(event) => openPage(event, path)}
            className="companion-bottom-link"
          >
            <span className="companion-bottom-icon">
              <Icon className="size-[19px]" aria-hidden="true" />
              {showUnread ? (
                <span className="companion-bottom-badge" aria-hidden="true">
                  {totalUnread > 99 ? "99+" : totalUnread}
                </span>
              ) : null}
            </span>
            <span className="companion-bottom-label">{shortLabel}</span>
          </Link>
        );
      })}
    </nav>
  );
}
