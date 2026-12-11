import { useRef, type ReactNode } from "react";

import { Skeleton } from "~/components/ui/skeleton";
import { useSkeletonMotion } from "~/features/motion/useSkeletonMotion";
import { cn } from "~/lib/utils";

interface PageShellProps {
  children: ReactNode;
  loading: boolean;
  variant: "list" | "grid" | "form" | "split";
  skeleton?: ReactNode;
  className?: string;
}

/**
 * Stable data slot inside the page's real shell.
 * Titles, actions and outer surfaces belong to the page and never get duplicated here.
 */
export function PageShell({
  children,
  loading,
  variant,
  skeleton,
  className,
}: PageShellProps) {
  return (
    <div
      className={cn("grid gap-4", className)}
      aria-busy={loading}
      aria-live="polite"
    >
      {loading ? (skeleton ?? <VariantOutline variant={variant} />) : children}
    </div>
  );
}

/* ──────────────────────────────────────────── */
/*  Variant outlines                            */
/* ──────────────────────────────────────────── */

function VariantOutline({ variant }: { variant: PageShellProps["variant"] }) {
  const scopeRef = useRef<HTMLDivElement | null>(null);
  useSkeletonMotion(scopeRef, "lines");

  switch (variant) {
    case "list":
      return (
        <div ref={scopeRef} data-skeleton-kind="content-list" className="grid gap-3" aria-hidden="true">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton
              key={i}
              tone="surface"
              motion="block"
              className="h-14 rounded-[var(--surface-radius-card)] border border-border/40"
            />
          ))}
        </div>
      );

    case "grid":
      return (
        <div ref={scopeRef} data-skeleton-kind="content-grid" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-hidden="true">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton
              key={i}
              tone="surface"
              motion="block"
              className="h-28 rounded-[var(--surface-radius-card)] border border-border/40"
            />
          ))}
        </div>
      );

    case "form":
      return (
        <div ref={scopeRef} data-skeleton-kind="content-form" className="grid gap-4" aria-hidden="true">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton
              key={i}
              tone="line"
              motion="line"
              className="h-12 rounded-[var(--surface-radius-field)] border border-border/40"
            />
          ))}
        </div>
      );

    case "split":
      return (
        <div ref={scopeRef} data-skeleton-kind="content-split" className="grid gap-4 md:grid-cols-2" aria-hidden="true">
          {Array.from({ length: 2 }, (_, i) => (
            <Skeleton
              key={i}
              tone="surface"
              motion="block"
              className="h-48 rounded-[var(--surface-radius-card)] border border-border/40"
            />
          ))}
        </div>
      );
  }
}
