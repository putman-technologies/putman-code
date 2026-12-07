import { useAtomValue } from "@effect/atom-react";
import type { LimitPoolWindow } from "@t3tools/shared/usageLimits";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { sidebarUsageMeters } from "./sidebarUsage";

function QuotaMeter({ provider, percent }: { provider: string; percent: number | undefined }) {
  const gt = useGT();
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-1 whitespace-nowrap text-xs text-sidebar-foreground">
        <span className="font-medium">{provider}</span>
        <span className="tabular-nums text-sidebar-muted-foreground">
          {percent === undefined ? "–" : gt("{percent}% left", { percent })}
        </span>
      </div>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-sidebar-foreground/15" aria-hidden>
        {percent !== undefined && (
          <div
            className="h-full rounded-full bg-sidebar-foreground/75"
            style={{ width: `${percent}%` }}
          />
        )}
      </div>
    </div>
  );
}

export function SidebarUsageBar() {
  const gt = useGT();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const minute = useNowMinute();
  const connected = new Map(
    [...presentations].filter(([, entry]) => entry.connection.phase === "connected"),
  );
  const meters = sidebarUsageMeters(connected, Date.parse(minute + ":00Z"));
  if (meters.length === 0) return null;
  const describe = (provider: string, window: LimitPoolWindow | undefined) =>
    window
      ? gt("{provider} · {window} · {percent}% left", {
          provider,
          window: window.label,
          percent: window.remainingPercent,
        })
      : gt("{provider} usage unavailable", { provider });
  const details = meters.map((meter) => describe(meter.label, meter.window));
  return (
    <div className="border-t border-sidebar-border px-1 pt-1 pb-0.5 group-data-[collapsible=icon]:hidden">
      <Tooltip>
        <TooltipTrigger
          render={
            <Link
              to="/usage"
              aria-label={gt("Open Usage. {details}", { details: details.join(". ") })}
              className={cn(
                "grid gap-x-3 rounded-md px-1 py-0.5 outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                meters.length > 1 && "grid-cols-2",
              )}
            />
          }
        >
          {meters.map((meter) => (
            <QuotaMeter
              key={meter.driver}
              provider={meter.label}
              percent={meter.window?.remainingPercent}
            />
          ))}
        </TooltipTrigger>
        <TooltipPopup side="top">
          <span className="whitespace-pre-line">{details.join("\n")}</span>
        </TooltipPopup>
      </Tooltip>
    </div>
  );
}
