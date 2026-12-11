import { ChevronRight } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

export function T2Disclosure({ label, children, className = "", ...props }: ComponentProps<"details"> & { label: ReactNode }) {
  return <details {...props} className={`t2-disclosure ${className}`}>
    <summary><ChevronRight aria-hidden="true" className="t2-disclosure-chevron size-4 shrink-0" /><span>{label}</span></summary>
    <div className="t2-disclosure-content pt-3">{children}</div>
  </details>;
}
