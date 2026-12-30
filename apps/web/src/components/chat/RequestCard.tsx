import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { T, useGT, Var } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useState, type ComponentProps, type ReactNode } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { Button, InlineButton } from "../ui/button";

/**
 * Slots for a request that waits on the user, such as an agent's question or an approval: a
 * header line (kind, who asks, age), a bold title, a short body and a footer of actions.
 * `Root` is the timeline's card; the composer's question draws its slots in a detached
 * `ComposerBanner.Root` instead.
 */
function Root({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="request-card"
      className={cn(
        "flex min-w-0 flex-col gap-1 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs shadow-composer dark:shadow-composer-dark",
        className,
      )}
      {...props}
    />
  );
}

function Header({ className, render, ...props }: useRender.ComponentProps<"div">) {
  const headerProps = {
    className: cn(
      "flex min-h-6 min-w-0 items-center gap-1.5 text-start text-xs text-muted-foreground",
      "[&:is(button)]:cursor-pointer [&:is(button)]:rounded-md [&:is(button)]:focus-visible:outline-2 [&:is(button)]:focus-visible:-outline-offset-2 [&:is(button)]:focus-visible:outline-ring",
      className,
    ),
    "data-slot": "request-card-header",
  };
  return useRender({
    defaultTagName: "div",
    render,
    props: mergeProps<"div">(headerProps, props),
  });
}

/** What is asked, such as "Question" or "Approval", in the warning color. */
function Kind({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 font-semibold text-warning-foreground [&>svg]:size-3.5 [&>svg]:shrink-0",
        className,
      )}
      {...props}
    />
  );
}

/** One fact on the header line after the kind: who asks, the thread, the age. */
function Meta({ className, ...props }: ComponentProps<"span">) {
  return (
    <>
      <span aria-hidden className="shrink-0 text-muted-foreground/50">
        ·
      </span>
      <span className={cn("min-w-0 truncate", className)} {...props} />
    </>
  );
}

function Title({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("min-w-0 text-sm font-semibold text-foreground wrap-anywhere", className)}
      {...props}
    />
  );
}

/** Body text held to two lines, with a toggle to read the rest when it runs longer. */
function Body({ className, children }: { className?: string; children: ReactNode }) {
  const gt = useGT();
  const [overflowing, setOverflowing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const watch = (element: HTMLElement | null) => {
    if (!element) return;
    const measure = () => setOverflowing(element.scrollHeight > element.clientHeight + 1);
    measure();
    return observeResize(element, measure);
  };
  return (
    <div className="flex min-w-0 flex-col items-start gap-0.5">
      <div
        ref={expanded ? undefined : watch}
        className={cn(
          "min-w-0 self-stretch text-xs/5 text-muted-foreground select-text wrap-anywhere",
          !expanded && "line-clamp-2",
          className,
        )}
      >
        {children}
      </div>
      {overflowing || expanded ? (
        <InlineButton tone="muted" onClick={() => setExpanded(!expanded)}>
          {expanded ? gt`Show less` : gt`Show more`}
        </InlineButton>
      ) : null}
    </div>
  );
}

function Footer({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="request-card-footer"
      className={cn(
        "mt-1.5 flex min-w-0 flex-wrap items-center justify-end gap-2 text-xs text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

/** "‹ 2 of 3 ›" with a dot per page; the caller decides which moves are allowed. */
function Pager({
  index,
  count,
  previousLabel,
  nextLabel,
  canGoPrevious,
  canGoNext,
  onPrevious,
  onNext,
}: {
  index: number;
  count: number;
  previousLabel: string;
  nextLabel: string;
  canGoPrevious: boolean;
  canGoNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
}) {
  const current = index + 1;
  return (
    <div data-slot="request-card-pager" className="me-auto flex items-center gap-1">
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={previousLabel}
        disabled={!canGoPrevious}
        onClick={onPrevious}
      >
        <ChevronLeftIcon />
      </Button>
      <span className="tabular-nums" aria-live="polite">
        <T>
          <span className="font-semibold text-foreground">
            <Var>{current}</Var>
          </span>{" "}
          of <Var>{count}</Var>
        </T>
      </span>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={nextLabel}
        disabled={!canGoNext}
        onClick={onNext}
      >
        <ChevronRightIcon />
      </Button>
      <span aria-hidden className="ms-1 flex items-center gap-1">
        {Array.from({ length: count }, (_, dot) => (
          <span
            key={dot}
            className={cn(
              "size-1.5 rounded-full",
              dot === index ? "bg-primary" : "bg-muted-foreground/30",
            )}
          />
        ))}
      </span>
    </div>
  );
}

export const RequestCard = { Root, Header, Kind, Meta, Title, Body, Footer, Pager };
