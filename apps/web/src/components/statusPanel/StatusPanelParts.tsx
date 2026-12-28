import type { ComponentProps, ReactNode } from "react";

import { cn } from "~/lib/utils";

/**
 * The thread status panel's slots. Cards compose these instead of repeating the panel's spacing,
 * heading and row treatments.
 */
function Section({ className, ...props }: ComponentProps<"section">) {
  return <section className={cn("flex min-w-0 flex-col", className)} {...props} />;
}

function Heading({
  title,
  detail,
  id,
  className,
}: {
  readonly title: ReactNode;
  readonly detail?: ReactNode;
  readonly id?: string;
  readonly className?: string;
}) {
  return (
    <div
      className={cn(
        "mb-2 flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground",
        className,
      )}
    >
      <h2 id={id} className="truncate font-normal">
        {title}
      </h2>
      {detail ? <span className="shrink-0 truncate tabular-nums">{detail}</span> : null}
    </div>
  );
}

function Card({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("rounded-xl border border-border bg-card p-3 text-card-foreground", className)}
      {...props}
    />
  );
}

/** A tile for a provider icon or a glyph, beside a row's two lines. */
function Tile({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-7.5 shrink-0 items-center justify-center rounded-lg bg-accent",
        className,
      )}
      {...props}
    />
  );
}

function RowText({
  title,
  detail,
  className,
}: {
  readonly title: ReactNode;
  readonly detail?: ReactNode;
  readonly className?: string;
}) {
  return (
    <span className={cn("flex min-w-0 flex-1 flex-col text-start", className)}>
      <span className="truncate text-sm font-medium text-foreground">{title}</span>
      {detail ? <span className="truncate text-xs text-muted-foreground">{detail}</span> : null}
    </span>
  );
}

export const StatusPanelParts = { Section, Heading, Card, Tile, RowText };
