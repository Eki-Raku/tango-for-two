import { useState } from "react";
import { createRoot } from "react-dom/client";
import { T2Help } from "../app/components/ui/t2-help";
import WorkshopHelp from "../app/features/role-workshop/components/WorkshopHelp";
import ImmersionToggle from "../app/features/role-workshop/components/ImmersionToggle";
import "../app/app.css";

function Fixture() {
  const [visible, setVisible] = useState(true);
  const [on, setOn] = useState(false);
  return <main>
    <h1>公共帮助组件技术夹具</h1>
    <button id="outside">外部操作</button>
    <button onClick={() => setVisible(current => !current)}>切换挂载</button>
    <div style={{ marginTop: 30 }}><WorkshopHelp label="兼容说明">兼容说明内容</WorkshopHelp></div>
    <ImmersionToggle on={on} onChange={setOn} />
    {visible && <T2Help label="延迟说明" openDelay={300} closeDelay={120}>延迟说明内容</T2Help>}
    <div id="edge" style={{ position: "fixed", right: 0, bottom: 0 }}>
      <T2Help label="边缘说明">边界说明内容：{"长内容需要换行，".repeat(50)}</T2Help>
    </div>
    <div style={{ height: 1200 }} />
  </main>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
