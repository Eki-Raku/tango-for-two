import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { RoleDaySchedule } from "../app/pages/TodaySchedule/RoleDaySchedule";
import { RoleWorldline } from "../app/pages/TodaySchedule/RoleWorldline";
import { fixtureState } from "./current-day-schedule.data";
import "../app/app.css";

function Fixture() {
  const [state, setState] = useState(() => fixtureState(new URLSearchParams(location.search).get("case") || "known"));
  useEffect(() => {
    const update = (event: Event) => setState(fixtureState((event as CustomEvent<string>).detail));
    window.addEventListener("schedule-fixture-update", update);
    return () => window.removeEventListener("schedule-fixture-update", update);
  }, []);
  return <div className="today-schedule-page t2-schedule page-shell soft-scrollbar" style={{ height: "100dvh", overflowY: "auto" }}>
    <header className="role-schedule-pagebar"><h1>日程</h1><span>示例角色 · 合成数据 · 隔离应用</span></header>
    <main className="role-calendar-content role-schedule-scene">
      <RoleDaySchedule {...state} />
      <RoleWorldline calendar={null} month="2026-10" loading={false}
        onPreviousMonth={() => {}} onNextMonth={() => {}} onCurrentMonth={() => {}} />
    </main>
  </div>;
}

createRoot(document.getElementById("root")!).render(<Fixture />);
