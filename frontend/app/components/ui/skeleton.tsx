import { cn } from "~/lib/utils"

type SkeletonProps = React.ComponentProps<"div"> & {
  tone?: "surface" | "muted" | "accent" | "line";
  shimmer?: boolean;
  motion?: "line" | "block" | "node" | "link";
};

function Skeleton({ className, tone = "surface", shimmer = true, motion, ...props }: SkeletonProps) {
  return (
    <div
      data-slot="skeleton"
      data-skeleton-motion={motion}
      className={cn(
        "t2-skeleton",
        `t2-skeleton-${tone}`,
        shimmer && "t2-skeleton-shimmer",
        className,
      )}
      {...props}
    />
  )
}

export { Skeleton }
