import { useLocation } from "react-router";
import { BookOpen, Network } from "lucide-react";
import { SceneLink } from "~/components/transition/SceneCut";
import "./MemoryDiaryNavigation.css";
import { useAccess } from "~/features/access/AccessProvider";

/** 记忆与日记共用悬浮切换入口，不占用画布布局空间。 */
export function MemoryDiaryNavigation() {
  const { canVisit } = useAccess();
  const location = useLocation();
  const roleId = Number(new URLSearchParams(location.search).get("role_id"));
  const roleSearch = Number.isSafeInteger(roleId) && roleId > 0 ? `?role_id=${roleId}` : "";
  const links = ([{ view: "memory", label: "记忆", Icon: Network }, { view: "diary", label: "日记", Icon: BookOpen }] as const)
    .filter(({ view }) => canVisit(`/${view}`));
  if (!links.length) return null;
  return <nav className="memory-diary-navigation" aria-label="记忆与日记">
    {links.map(({ view, label, Icon }) => {
      const current = location.pathname === `/${view}`;
      return <SceneLink key={view} className="t2-selection-tab" to={`/${view}${roleSearch}`} aria-current={current ? "page" : undefined}>
        <Icon aria-hidden="true" />
        <span>{label}</span>
      </SceneLink>;
    })}
  </nav>;
}
