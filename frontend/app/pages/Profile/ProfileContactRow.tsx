import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { T2Button } from "~/components/ui/t2-button";

export function ContactRow({ icon, label, value, onEdit, disabled }: {
  icon: ReactNode;
  label: string;
  value: string;
  onEdit: () => void;
  disabled?: boolean;
}) {
  return <T2Button variant="ghost" disabled={disabled} className="profile-account-row" aria-label={`${value === "未绑定" ? "绑定" : "更换"}${label}`} aria-haspopup="dialog" onClick={onEdit}>
    <span className="profile-row-icon">{icon}</span>
    <span className="profile-row-copy"><span>{label}</span><small>{value}</small></span>
    <span className="profile-row-action">{value === "未绑定" ? "绑定" : "更换"}<ChevronRight /></span>
  </T2Button>;
}
