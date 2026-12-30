import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";

/** The ember count of things waiting on the user, on tiles, rows and the Approvals button. */
export function SidebarCountBadge({
  count,
  className,
  ...rest
}: { readonly count: number } & Omit<ComponentProps<"span">, "children">) {
  if (count <= 0) return null;
  return (
    <span
      aria-hidden
      {...rest}
      className={cn(
        "inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-3xs leading-none font-semibold text-primary-foreground tabular-nums",
        className,
      )}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}
