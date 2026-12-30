import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronDownIcon, FlameIcon } from "lucide-react";
import { memo } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useQuietThreadShell } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { sidebarUsageMeters } from "../sidebar/sidebarUsage";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";

/**
 * What is left of the thread's provider plan, from the same meters as the sidebar's usage bar.
 * Another provider's thread, or none, shows the plan with the least left.
 */
export const ChatHeaderUsagePill = memo(function ChatHeaderUsagePill({
  threadRef,
}: {
  /** Null for a draft, which has no provider of its own yet. */
  threadRef: ScopedThreadRef | null;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const providerInstanceId = useQuietThreadShell(threadRef)?.providerInstanceId ?? null;
  // Usage rides on provider status pushes, so only this pill re-renders with them, not the header.
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const minute = useNowMinute();
  const connected = new Map(
    [...presentations].filter(([, entry]) => entry.connection.phase === "connected"),
  );
  const meters = sidebarUsageMeters(connected, Date.parse(minute + ":00Z")).flatMap((meter) =>
    meter.window ? [{ ...meter, window: meter.window }] : [],
  );
  const threadDriver =
    providerInstanceId === null
      ? undefined
      : [...connected.values()]
          .flatMap((entry) => entry.serverConfig?.providers ?? [])
          .find((provider) => provider.instanceId === providerInstanceId)?.driver;
  const shown =
    meters.find((meter) => meter.driver === threadDriver) ??
    meters.toSorted(
      (left, right) => left.window.remainingPercent - right.window.remainingPercent,
    )[0];
  if (shown === undefined) return null;
  const openUsage = () => void navigate({ to: "/usage" });
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="xs"
            variant="secondary"
            // A narrow header keeps its room for the thread title: the pill drops the provider, then hides.
            className="hidden @lg/chat-header:inline-flex"
            aria-label={gt`Usage: ${{ provider: shown.label }}, ${{ percent: shown.window.remainingPercent }}% left. Show usage`}
          />
        }
      >
        <FlameIcon aria-hidden className="text-primary" />
        <span className="hidden whitespace-nowrap tabular-nums @2xl/chat-header:inline">
          {gt`${{ provider: shown.label }} · ${{ percent: shown.window.remainingPercent }}% left`}
        </span>
        <span className="whitespace-nowrap tabular-nums @2xl/chat-header:hidden">
          {gt`${{ percent: shown.window.remainingPercent }}% left`}
        </span>
        <ChevronDownIcon aria-hidden className="-me-0.5 text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuGroup>
          <MenuGroupLabel>{gt`Usage left`}</MenuGroupLabel>
          {meters.map((meter) => (
            <MenuItem key={meter.driver} onClick={openUsage}>
              <span className="min-w-0 truncate">
                {gt`${{ provider: meter.label }} · ${{ window: meter.window.label }}`}
              </span>
              <MenuItemDetail>
                {gt`${{ percent: meter.window.remainingPercent }}% left`}
              </MenuItemDetail>
            </MenuItem>
          ))}
        </MenuGroup>
        <MenuSeparator />
        <MenuItem onClick={openUsage}>{gt`Open Usage`}</MenuItem>
      </MenuPopup>
    </Menu>
  );
});
