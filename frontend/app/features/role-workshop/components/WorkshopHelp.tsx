import type { ReactNode } from "react";
import { T2Help } from "~/components/ui/t2-help";

/** 保留工坊调用 API；交互与说明样式统一由公共帮助组件负责。 */
export default function WorkshopHelp({ label, children }: { label: string; children: ReactNode }) {
  return <T2Help label={label} className="ml-1">{children}</T2Help>;
}
