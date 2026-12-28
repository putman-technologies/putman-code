import type { PersonBadge } from "@t3tools/client-runtime/state/people";

import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

/** A person's initials in a circle, named by its tooltip and accessible label. */
export function PersonInitials({
  badge,
  label: labelProp,
  size = "sm",
}: {
  readonly badge: PersonBadge;
  /** Defaults to the name; a sentence such as "Started by Joelene" reads better in a list. */
  readonly label?: string;
  readonly size?: "sm" | "md";
}) {
  const label = labelProp ?? badge.name;
  return (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={label}
          className={cn(
            "inline-flex shrink-0 select-none items-center justify-center rounded-full bg-muted font-medium leading-none text-muted-foreground tabular-nums",
            size === "sm" ? "size-4 text-4xs" : "size-7 text-xs",
          )}
        />
      }
      side="top"
      label={label}
    >
      {badge.initials}
    </SharedTooltipTrigger>
  );
}
