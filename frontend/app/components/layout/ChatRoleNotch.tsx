import { publicBrand } from "~/branding/publicBrand";
import type { ReactNode } from "react";

export function ChatRoleNotch({ name, label, kind, connected, children }: {
  name: string; label: string; kind: string; connected: boolean;
  children?: ReactNode;
}) {
  return <div className="chat-role-notch" data-role-status-kind={kind}
    data-role-connected={connected ? "true" : "false"}>
    <img className="chat-role-notch-logo" src={publicBrand.logo_path}
      alt={publicBrand.public_name} width={40} height={40} />
    {children ?? <><span className="chat-role-notch-name" title={name}>{name}</span>
    {label ? <span className="chat-role-notch-presence" role="status" aria-live="polite" title={label}>
      <span className="chat-role-notch-status" />
      <span className="chat-role-notch-status-label">{label}</span>
    </span> : null}</>}
  </div>;
}
